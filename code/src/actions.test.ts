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
  const result=await t.execute("call",{command,reason:"visible"},undefined,undefined,{} as any);
  assert(result.terminate);
}
assert.deepEqual(proposals.map(p=>p.command),commands);
history[0].commands=["open fridge 1","help","look","help"];
await assert.rejects(t.execute("bad",{command:commands[0]},undefined,undefined,{} as any),(err:Error)=>{
  const failure=JSON.parse(err.message);
  assert.equal(failure.executed,false);
  assert.equal(failure.success,false);
  assert.equal(failure.command,commands[0]);
  assert.match(failure.errorMessage,/Unavailable/);
  assert.deepEqual(failure.commands,history[0].commands);
  return true;
});
assert.equal(proposals.length,2);
const body:any={tools:[{type:"function",function:{name:t.name,parameters:t.parameters}},{function:{name:"history"}}]};
actionPayload(body,history[0].commands,true);
assert.deepEqual(body.tools.map((t:any)=>t.function.name),["alfworld_action"]);
assert.equal(body.tools[0].function.parameters.properties.command.enum,undefined);
const regular={tools:[...body.tools,{function:{name:"history"}}]};
const earlier=structuredClone(regular);
actionPayload(earlier,commands,false);
actionPayload(regular,history[0].commands,false);
assert.deepEqual(earlier.tools,regular.tools);
assert.equal(regular.tools.length,2);
assert.throws(()=>actionPayload(regular,[],false),/No legal environment action/);
await t.execute("retry",{command:"open fridge 1",reason:"closed"},undefined,undefined,{} as any);
assert.equal(proposals.at(-1)?.command,"open fridge 1");
assert.equal(body.parallel_tool_calls,false);
assert.equal(body.tool_choice,"required");
// An accepted command that fails in THOR must carry the *next* observation.
const {choose}=await import("./protocol.ts");
const next={...history[0],success:false,errorMessage:"Blocked",commands:["look","inventory"]};
await choose({
  critic:false,log:()=>{},execute:async()=>next,
  ask:async(_role,_phase,_input,_frame,_hold,submit)=>{
    const result=await submit!({command:"open fridge 1",reason:"",callId:"blocked"});
    assert.deepEqual(result.data,{...next,executed:true,phase:"propose",plan:"find mug"});
    return "";
  }
},history[0],"find mug");
console.log("PASS native command options, invalid command feedback, execution failure and action-only mode");

assert((t.parameters as any).required.includes("reason"));
assert(!("updatedPlan" in (t.parameters as any).properties));
for(const reason of [undefined,"","   "]) {
  await assert.rejects(t.execute("blank",{command:"help",reason},undefined,undefined,{} as any),/nonblank/);
}
const {renderPlan,updatePlanTool}=await import("./actions.ts");
const draft={subgoals:["[x] Found mug","Deliver mug"],currentFocus:"Deliver",observedConstraints:[]};
const rendered=renderPlan("Find mug",draft);
assert(rendered.includes("## Goal\n\nFind mug") && rendered.includes("- [x] Found mug") && rendered.includes("- [ ] Deliver mug"));
const update=updatePlanTool(()=>"Find mug",()=>assert.fail("invalid update"));
await assert.rejects(update.execute("blank",{plan:draft,reason:" "},undefined,undefined,{} as any),/nonblank/);
