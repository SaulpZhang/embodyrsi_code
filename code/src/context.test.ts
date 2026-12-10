import test from "node:test";
import assert from "node:assert/strict";
import {fitContext,guardedRequest} from "./context.ts";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";

const task=[{role:"system",content:"policy"},{role:"user",content:"goal"}];
const obs={role:"user",content:[{type:"text",text:"current"},{type:"image_url",image_url:{url:"data:image/png;base64,AAAA"}}]};
function pair(id:string,n=1000){
  return [{role:"assistant",tool_calls:[{id},{id:id+"b"}]},
          {role:"tool",tool_call_id:id,content:"x".repeat(n)},
          {role:"tool",tool_call_id:id+"b",content:"ok"}];
}
const raw=JSON.stringify({tools:[{type:"function"}],messages:[...task,obs,...pair("old"),...pair("new")]});
const overflow=()=>new Response("Input length (131113) exceeds model's maximum context length (131072).",{status:400});

test("trim complete groups within one turn only when needed",()=>{
  assert.equal(fitContext(raw),raw);
  const request={messages:[...task,obs,...pair("old",150000),...pair("new")],tools:[{name:"test"}]};
  assert.deepEqual(JSON.parse(fitContext(JSON.stringify(request))),{...request,messages:[...task,obs,...pair("new")]});
});
test("no loop, no retries for unrelated errors or unchanged input",async()=>{
  for(const [body,make,expected] of [[raw,overflow,2],[raw,()=>new Response("bad schema",{status:400}),1],
      [JSON.stringify({messages:task}),overflow,1]] as const){
    let count=0;
    const res=await guardedRequest(body,async()=>{count++;return make();});
    assert.equal(count,expected);
    assert.equal(res.status,400);
    assert.ok(await res.text());
  }
});
test("trace both wire attempts, stream successful retry unchanged",async()=>{
  const orig=globalThis.fetch,dir=mkdtempSync(tmpdir()+"/wire-");
  const bodies:string[]=[];
  globalThis.fetch=async(_,init)=>{
    assert.equal(new Headers(init?.headers).has("x-embody-local-trace"),false);
    bodies.push(String(init?.body));
    return bodies.length===1?overflow():new Response('data: {"choices":[{"finish_reason":"stop"}]}\n\n');
  };
  try{
    const {traceCompletions}=await import("./completions.ts");
    const trace=traceCompletions(dir,()=>({role:"TASK"}));
    const response=await fetch("http://localhost/v1/chat/completions",{method:"POST",headers:trace.headers,body:raw});
    assert.match(await response.text(),/stop/);
    await trace.close();
    assert.equal(bodies.length,2);
    assert.deepEqual(JSON.parse(bodies[1]).messages,[...task,obs,...pair("new")]);
    for(const i of [0,1]){
      const entry=JSON.parse(readFileSync(dir+"/completions/0000"+(i+1)+".json","utf8"));
      assert.equal(entry.http_status,i?200:400);
      assert.equal(entry.request.messages.length,JSON.parse(bodies[i]).messages.length);
    }
  }finally{globalThis.fetch=orig;rmSync(dir,{recursive:true,force:true});}
});
