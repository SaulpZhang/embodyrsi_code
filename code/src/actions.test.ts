import assert from "node:assert/strict";
import {actionNames, actionPayload, actionTools, type Proposal} from "./actions.ts";
const commands=["go to fridge 1","take mug 2 from desk 1"];
const history=[{frame:"0.png",goal_conditions_met:0,goal_conditions_total:1,instruction:"find mug",commands,held:[],previous:"",success:true}];
const proposals:Proposal[]=[];
const tools=actionTools(async p=>{proposals.push(p);return [{type:"text",text:"ok"}];});
assert.deepEqual([...actionNames],["alfworld_action"]);
assert.equal(tools.length,1);
const t=tools[0];
for(const command of commands) {
  const result=await t.execute("call",{command,reason:"visible"},undefined,undefined,{} as any);
  assert(result.terminate);
}
assert.deepEqual(proposals.map(p=>p.command),commands);
history[0].commands=["open fridge 1","help","look","help"];
const raw=["  go to sofa 1  ","move mug 2 to box 1","put mug 2 in/on box 1","unknown",""];
for(const command of raw) await t.execute("raw",{command,reason:"test"},undefined,undefined,{} as any);
assert.deepEqual(proposals.map(p=>p.command),[...commands,...raw]);
const body:any={tools:[{type:"function",function:{name:t.name,parameters:t.parameters}},{function:{name:"history"}}]};
actionPayload(body,true);
assert.deepEqual(body.tools.map((t:any)=>t.function.name),["alfworld_action"]);
assert.equal(body.tools[0].function.parameters.properties.command.enum,undefined);
const regular={tools:[...body.tools,{function:{name:"history"}}]};
const earlier=structuredClone(regular);
actionPayload(earlier,false);
actionPayload(regular,false);
assert.deepEqual(earlier.tools,regular.tools);
assert.equal(regular.tools.length,2);
assert.throws(()=>actionPayload({tools:[]},false),/Missing alfworld_action/);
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
    const {success,...observation}=next;
    assert.deepEqual(result.data,{...observation,action_success:false,executed:true,phase:"propose",plan:"find mug"});
    return "";
  }
},history[0],"find mug");
console.log("PASS verbatim command submission, including unlisted commands, execution failure and action-only mode");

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
