import {guardedRequest} from "./context.ts";
import {mkdirSync,writeFileSync,renameSync,existsSync} from "node:fs";
import {createHash,randomUUID} from "node:crypto";

// A local marker distinguishes agents even when they share one endpoint/model.
// Strip it before forwarding. Never persist headers or the endpoint.
const marker="x-embody-local-trace";
type Recorder=(body:string,send:()=>Promise<Response>)=>Promise<Response>;
const recorders=new Map<string,Recorder>();
const forward=globalThis.fetch;
const traced:typeof fetch=async(input,init)=>{
  const headers=new Headers(init?.headers ?? (input instanceof Request?input.headers:undefined));
  const record=recorders.get(headers.get(marker)??"");
  if(!record) return forward(input,init);
  headers.delete(marker);
  const send=()=>forward(input,{...init,headers});
  const url=input instanceof Request?input.url:String(input);
  if(!/\/chat\/completions\/?(?:\?|$)/.test(url)) return send();
  const body=typeof init?.body==="string"?init.body:input instanceof Request?await input.clone().text():"";
  if(!body) return record(body,send);
  headers.delete("content-length");
  return guardedRequest(body, wire=>record(wire,()=>forward(input,{...init,headers,body:wire})));
};

export function mergeChunks(raw:string) {
  const result:any={object:"chat.completion",choices:[]};
  for(const block of raw.split(/\r?\n\r?\n/)){
    const data=block.split(/\r?\n/).filter(l=>l.startsWith("data:")).map(l=>l.slice(5).trimStart()).join("\n");
    if(!data || data.trim()==="[DONE]") continue;
    const chunk=JSON.parse(data);
    for(const [k,v] of Object.entries(chunk)) if(k!=="object" && k!=="choices" && v!=null) result[k]=v;
    for(const c of chunk.choices??[]){
      const index=c.index??0;
      const out=result.choices[index]??={index,message:{role:"assistant",content:null},finish_reason:null};
      const m=out.message;
      if(c.finish_reason!=null) out.finish_reason=c.finish_reason;
      for(const [k,v] of Object.entries(c.delta??{})){
        if(v==null) continue;
        if(k==="tool_calls"){
          for(const t of v as any[]){
            const call=(m.tool_calls??=[])[t.index??0]??={type:"function",function:{name:"",arguments:""}};
            if(t.id) call.id=t.id;
            for(const key of ["name","arguments"]) call.function[key]+=t.function?.[key]??"";
          }
        } else if(typeof v==="string" && k!=="role") m[k]=(m[k]??"")+v;
        else m[k]=v;
      }
    }
  }
  return result;
}

export function traceCompletions(cwd:string,context:()=>object){
  const token=randomUUID(),dir=cwd+"/completions";
  mkdirSync(dir+"/images",{recursive:true,mode:0o700});
  let count=0;
  const jobs=new Set<Promise<void>>();
  function imageRef(_key:string,value:any){
    if(typeof value!=="string" || !value.startsWith("data:image/")) return value;
    const match=/^data:image\/(png|jpeg|webp|gif);base64,/.exec(value);
    if(!match) return value;
    const data=Buffer.from(value.slice(match[0].length),"base64");
    const path="images/"+createHash("sha256").update(data).digest("hex")+"."+match[1];
    if(!existsSync(dir+"/"+path)) writeFileSync(dir+"/"+path,data,{mode:0o600});
    return path;
  }
  recorders.set(token,async(body,send)=>{
    const file=dir+"/"+String(++count).padStart(5,"0")+".json";
    const entry:any={...context(),started_at:new Date().toISOString(),status:"pending"};
    function save(){
      try{
        writeFileSync(file+".tmp",JSON.stringify(entry,null,2)+"\n",{mode:0o600});
        renameSync(file+".tmp",file);
      }catch{console.warn("Could not save completion",file);}
    }
    try{entry.request=JSON.parse(JSON.stringify(JSON.parse(body),imageRef));save();}
    catch{console.warn("Could not capture request",file);}
    let res:Response;
    try{res=await send();}
    catch(e){entry.status="network_error";entry.error=e instanceof Error?e.name:"fetch failed";save();throw e;}
    entry.http_status=res.status;
    const job=(async()=>{
      try{
        const raw=await res.clone().text();
        const sse=raw.trimStart().startsWith("data:") || res.headers.get("content-type")?.includes("text/event-stream");
        entry.response=sse?mergeChunks(raw):JSON.parse(raw);
        entry.status=!res.ok || entry.response?.error?"error":sse && !entry.response.choices.some((c:any)=>c?.finish_reason!=null)?"incomplete":"complete";
      }catch{entry.status="capture_error";}
      entry.finished_at=new Date().toISOString();
      save();
    })();
    jobs.add(job);
    void job.then(()=>jobs.delete(job));
    return res;
  });
  globalThis.fetch=traced;
  return {headers:{[marker]:token},async close(){
    recorders.delete(token);
    if(!recorders.size && globalThis.fetch===traced) globalThis.fetch=forward;
    await Promise.all(jobs);
  }};
}
