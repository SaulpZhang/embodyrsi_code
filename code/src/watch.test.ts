import assert from "node:assert/strict";
import {Monitor,parseWatch,type Watch} from "./watch.ts";
import {plan,choose,type Ask} from "./protocol.ts";
import {reviewTool,parseReview,reflectionInput,interventionLog,type Intervention} from "./reviews.ts";
import type {View} from "./harness.ts";

const initial:View={frame:"0000.png",instruction:"Find a mug",commands:["look"],previous:"",
  held:[],success:true,goal_conditions_met:0,goal_conditions_total:3,won:false};
const observed=(command:string,ok=true,met=0):View=>({...initial,previous:command,success:ok,goal_conditions_met:met});
const history=[initial,observed("look",false),observed("look",false)];
const monitor=new Monitor();
assert.deepEqual(parseWatch({}),{});
for(const v of [1,null,[],{no_progress:0},{after_steps:-1},{after_steps:1.1},{plan_change:1},
  {inventory_change:"true"},{progress_regression:null},{unknown:true}]) assert.throws(()=>parseWatch(v));
assert.throws(()=>parseReview({decision:"PASS"},true));
assert.throws(()=>parseReview({decision:"PASS",watch:{}},false));
assert.throws(()=>parseReview({decision:"STOP",watch:{}},true));
const verdict={decision:"PASS",watch:{after_steps:2}};
let saved;
await reviewTool(r=>saved=r,true).execute("id",verdict,undefined,undefined,{} as any);
assert.deepEqual(saved,verdict);
monitor.arm(0,{consecutive_failures:2,after_steps:2,repeated_action:2,no_progress:2});
assert.deepEqual(monitor.check(history.slice(0,2)).triggered_by,[]);
assert.deepEqual(monitor.check(history).triggered_by.sort(),["after_steps","consecutive_failures","no_progress","repeated_action"]);
monitor.arm(2,{consecutive_failures:2,repeated_action:2,no_progress:2});
assert.deepEqual(monitor.check([...history,observed("look",false)]).triggered_by,[]);
monitor.arm(0,{progress_change:true,progress_regression:true,inventory_change:true});
const gain=observed("clean",true,2);
assert.deepEqual(monitor.check([initial,gain]).triggered_by,["progress_change"]);
monitor.arm(1,{progress_change:true,progress_regression:true,inventory_change:true});
assert.deepEqual(monitor.check([initial,gain,{...initial,held:["Mug"]}]).triggered_by,
  ["progress_regression","progress_change","inventory_change"]);
monitor.arm(0,{no_progress:2,consecutive_failures:2,repeated_action:2});
assert.deepEqual(monitor.check([initial,observed("a",false),gain,observed("b",false)]).triggered_by,[]);
monitor.arm(0,{plan_change:true});
monitor.planChanged();
assert.deepEqual(monitor.check([initial]).triggered_by,["plan_change"]);
monitor.arm(0,{});
assert.deepEqual(monitor.check(history).triggered_by,[]);

const views=[initial],inputs:any[]=[],actions:string[]=[],rows:Intervention[]=[];
const watches:Watch[]=[{after_steps:10,no_progress:10},{plan_change:true},{}];
const ask:Ask=async(role,phase,input,frame,hold,submit)=>{
  if(role==="CTA"){
    inputs.push(input);
    const watch=watches.shift();
    assert(watch);
    return JSON.stringify(phase==="review" && inputs.length===2?
      {decision:"SUGGEST",problem:"risk",evidence:"no progress",suggestion:"inventory",watch}:
      {decision:"PASS",watch});
  }
  if(actions.length===11) submit!.updatePlan?.("changed","new evidence");
  const command=phase==="plan"?"search":phase==="decide"?"inventory":"look";
  const data=await submit!({command,reason:"test",callId:"id"});
  if("advice" in data.data) assert(!("watch" in (data.data.advice as object)));
  return command;
};
const flow={monitor:new Monitor(),ask,critic:true,history:views,log:()=>{},
  execute:async(command:string)=>{
    actions.push(command);
    const view={...observed(command),frame:actions.length+".png"};
    views.push(view);
    return view;
  }};
let global=await plan(flow,initial);
for(let i=0;i<15;i++){
  const v=views[i];
  const d=await choose(flow,v,global);
  global=d.plan;
  rows.push({step:i+1,original_proposal:d.originalCommand,final_action:d.action,review:d.review,
    wakeup:d.wakeup,before:v,after:views[i+1],action_changed:d.correctionCandidate});
}
assert.equal(inputs.length,3);
assert.equal(actions.length,15);
assert.deepEqual(inputs[1].wakeup.triggered_by,["after_steps","no_progress"]);
assert.equal(inputs[1].executed_history.length,10);
assert.equal(inputs[1].pending_proposal.executed,false);
assert.equal(actions[10],"inventory");
assert.deepEqual(inputs[2].wakeup.triggered_by,["plan_change"]);
assert.deepEqual(inputs[2].executed_history.map((x:any)=>x.command),["inventory"]);
const reflection=reflectionInput(interventionLog(rows,false));
assert.equal(reflection.filter(r=>r.decision==="SLEEP").length,13);
assert.equal(reflection[10].subsequent_outcome?.steps_observed,1);
assert.equal(reflection[11].subsequent_outcome?.steps_observed,4);
assert.deepEqual(reflection[11].next_watch,{});
const missing=await choose({...flow,monitor:new Monitor(),ask:async(role,...args)=>
  role==="CTA"?'{"decision":"PASS"}':ask(role,...args)},initial,global);
assert.equal(missing.review,null);
assert.deepEqual(missing.wakeup?.triggered_by,["review_unavailable"]);
assert.equal(actions.length,16);
console.log("PASS adaptive windows, all triggers, skipped reviews, plan changes, fallback and reflection");
