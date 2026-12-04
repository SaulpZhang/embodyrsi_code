import assert from "node:assert/strict";
import {actionNames, actionPayload, actionTools, type Proposal} from "./actions.ts";
const commands=["go to fridge 1","take mug 2 from desk 1"];
const history=[{frame:"0.png",instruction:"find mug",commands,held:[],previous:"",success:true}];
const proposals:Proposal[]=[];
const tools=actionTools(history,async p=>{proposals.push(p);return [{type:"text",text:"ok"}];});
assert.deepEqual([...actionNames],["alfworld_action"]);
assert.equal(tools.length,1);
const t=tools[0];
for(const command of commands) {
  const result=await t.execute("call",{command},undefined,undefined,{} as any);
  assert(result.terminate);
}
assert.deepEqual(proposals.map(p=>p.command),commands);
history[0].commands=["open fridge 1"];
await assert.rejects(t.execute("bad",{command:commands[0]},undefined,undefined,{} as any),/Unavailable/);
assert.equal(proposals.length,2);
const body:any={tools:[{type:"function",function:{name:t.name,parameters:t.parameters}},{function:{name:"history"}}]};
actionPayload(body,history[0].commands,true);
assert.deepEqual(body.tools.map((t:any)=>t.function.name),["alfworld_action"]);
assert.deepEqual(body.tools[0].function.parameters.properties.command.enum,history[0].commands);
assert.equal(body.parallel_tool_calls,false);
assert.equal(body.tool_choice,"required");
console.log("PASS native command options, stale command rejection and action-only mode");
