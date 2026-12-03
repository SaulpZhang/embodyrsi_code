import assert from "node:assert/strict";
import {actionNames, actionPayload, actionTools, type Proposal} from "./actions.ts";
const commands=[...actionNames].map((name,i)=>i<5?name:name+" Mug#8");
const history=[{frame:"0.png",instruction:"find mug",commands,held:[],previous:"",success:true}];
const proposals:Proposal[]=[];
const tools=actionTools(history,p=>proposals.push(p));
assert.equal(tools.length,11);
for(const t of tools) {
  const key=t.name==="PutObject"?"receptacleId":"objectId";
  const args=commands.includes(t.name)?{}:{[key]:"Mug#8"};
  const result=await t.execute("call",args,undefined,undefined,{} as any);
  assert(result.terminate);
}
assert.deepEqual(proposals.map(p=>p.command),commands);
assert.equal(history.length,1);
await assert.rejects(tools.find(t=>t.name==="PickupObject")!.execute("bad",{objectId:"Mug#7"},undefined,undefined,{} as any),/Unavailable/);
assert.equal(proposals.length,11);
const body:any={tools:tools.map(t=>({type:"function",function:{name:t.name,parameters:t.parameters}}))};
actionPayload(body,["MoveAhead","PutObject Fridge#1"],true);
assert.deepEqual(body.tools.map((t:any)=>t.function.name),["MoveAhead","PutObject"]);
assert.deepEqual(body.tools[1].function.parameters.properties.receptacleId.enum,["Fridge#1"]);
assert.equal(body.parallel_tool_calls,false);
assert.equal(body.tool_choice,"required");
console.log("PASS eleven action tools, dynamic targets, rejection and no environment side effects");
