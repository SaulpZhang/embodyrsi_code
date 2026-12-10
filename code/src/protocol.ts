import {appendFileSync,renameSync,writeFileSync} from "node:fs";
import type { Role } from "./agents.ts";
import { goalProgress, type View } from "./harness.ts";
import type { Proposal } from "./actions.ts";

export type Submit={
  (proposal:Proposal):Promise<{data:object;frame?:string}>;
  updatePlan?:(plan:string,reason:string)=>void;
};
export type Ask = (role:Role,phase:string,input:object,frame?:string,hold?:number,
  submit?:Submit)=>Promise<string>;
type Flow = {ask:Ask; critic:boolean; log:(e:object)=>void; execute:(action:string)=>Promise<View>};
// Only errors identified at the model boundary may bypass a review.
export class DecisionError extends Error {}
async function review(flow:Flow,phase:"plan"|"review",input:object,frame:string,hold:number) {
  try {
    const reply=await flow.ask("CTA",phase,input,frame,hold);
    if(!reply.trim()) throw new DecisionError("Empty CTA review");
    return verdict(reply);
  } catch(error) {
    if(!(error instanceof DecisionError)) throw error;
    const event={role:"CTA",phase,frame,type:"review_fallback",reason:error.message,
      fallback:phase==="plan"?"original_plan":"original_proposal"};
    flow.log(event);
    console.warn("CTA review unavailable",event);
    return null;
  }
}
function verdict(reply:string) {
  const value=reply.trim();
  return /^(?:\*\*)?PASS(?:\*\*)?[.!]?$/i.test(value) ? "PASS" : value;
}

export async function plan(flow:Flow,view:View) {
  const {ask,critic,log}=flow;
  const hold=critic?3:2;
  let plan="",advice="PASS";
  const submit=(needsReview:boolean):Submit=>async p=>{
    const previousPlan=plan;
    plan=p.command;
    log({globalPlan:plan,...(previousPlan?{previousPlan,phase:"revise",advice}:{phase:"plan"})});
    if(needsReview && critic){
      const result=await review(flow,"plan",{...view,plan},view.frame,hold+1);
      if(result===null) return {data:{...goalProgress(view),phase:"propose",plan,commands:view.commands}};
      advice=result;
      log({planningRound:1,plan,advice});
      if(advice!=="PASS") return {data:{...goalProgress(view),phase:"revise",plan,advice}};
    }
    return {data:{...goalProgress(view),phase:"propose",plan,commands:view.commands}};
  };
  await ask("TASK","plan",view,view.frame,hold+(critic?2:0),submit(true));
  if(advice!=="PASS") await ask("TASK","revise",{...view,plan,advice},view.frame,hold,submit(false));
  return plan;
}

export async function choose(flow:Flow,view:View,plan:string) {
  const {ask,critic,log,execute}=flow;
  let proposal="",first="",action:string|undefined,advice="PASS";
  const dialogue:{proposal:string;advice:string}[]=[];
  const submit=(phase:"propose"|"decide"):Submit=>{
    const handle:Submit=async p=>{
      if(phase==="propose"){
        first=p.command;
        proposal=[p.reason,first].filter(Boolean).join("\n");
        if(critic){
          const result=await review(flow,"review",{...view,plan,proposal},view.frame,1);
          if(result!==null) {
            advice=result;
            dialogue.push({proposal,advice});
            log({frame:view.frame,round:1,plan,proposal,advice});
            if(advice!=="PASS") return {data:{...goalProgress(view),phase:"decide",executed:false,proposal,advice,plan,commands:view.commands}};
          }
        }
      }
      if(action!==undefined) throw Error("Already executed this step");
      action=p.command;
      const next=await execute(action);
      return {data:{...next,executed:true,phase:next.done?"done":"propose",plan},frame:next.frame};
    };
    handle.updatePlan=(next,reason)=>{
      if(next===plan) return;
      log({frame:view.frame,phase,previousPlan:plan,globalPlan:next,reason});
      plan=next;
    };
    return handle;
  };
  await ask("TASK","propose",{...view,plan},view.frame,critic?2:0,submit("propose"));
  if(advice!=="PASS") await ask("TASK","decide",{...view,plan,proposal,advice},view.frame,0,submit("decide"));
  if(action===undefined) throw Error("Missing execution");
  return {proposal,dialogue,action,plan,correctionCandidate:action!==first};
}

// The runtime owns this file outside the writable, inherited agent workspace.
export function episodeRecorder(dir:string) {
  return (e:object) => {
    if("globalPlan" in e && typeof e.globalPlan==="string") {
      const path=dir+"/TASK/PLAN.md";
      writeFileSync(path+".tmp",e.globalPlan);
      renameSync(path+".tmp",path);
    }
    appendFileSync(dir + "/events.jsonl",JSON.stringify(e)+"\n");
  };
}
