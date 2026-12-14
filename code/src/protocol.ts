import {appendFileSync,renameSync,writeFileSync} from "node:fs";
import type { Role } from "./agents.ts";
import { goalProgress, type View } from "./harness.ts";
import {parseReview,reviewInput,type Review} from "./reviews.ts";
import type {Monitor,Wakeup} from "./watch.ts";
import type { Proposal } from "./actions.ts";

export type Submit={
  (proposal:Proposal):Promise<{data:object;frame?:string}>;
  updatePlan?:(plan:string,reason:string)=>void;
};
export type Ask = (role:Role,phase:string,input:object,frame?:string,hold?:number,
  submit?:Submit)=>Promise<string>;
type Flow = {monitor?:Monitor; ask:Ask; history?:View[]; critic:boolean; log:(e:object)=>void; execute:(action:string)=>Promise<View>};
// Only errors identified at the model boundary may bypass a review.
export class DecisionError extends Error {}
async function review(flow:Flow,view:View,plan:string,hold:number,p?:Proposal,wakeup?:Wakeup) {
  const phase=p?"review":"plan";
  const frame=view.frame;
  const legacy=process.env.EMBODY_LEGACY_REVIEW==="1";
  const input=legacy ? {...view,plan,...(p?{proposal:[p.reason,p.command].filter(Boolean).join("\n")}:{})}
    :reviewInput(view,flow.history??[view],plan,p,wakeup);
  try {
    const reply=await flow.ask("CTA",phase,input,frame,hold);
    if(legacy) {
      if(!reply.trim()) throw new DecisionError("Empty CTA review");
      return {advice:/^(?:\*\*)?PASS(?:\*\*)?[.!]?$/i.test(reply.trim())?"PASS":reply.trim(),review:null};
    }
    try {
      const {watch,...review}=parseReview(JSON.parse(reply),!!flow.monitor);
      if(watch) flow.monitor?.arm((flow.history?.length??1)-1,watch);
      return {advice:review.decision==="PASS"?"PASS":JSON.stringify(review),review,watch};
    }
    catch {throw new DecisionError("Missing or invalid review_action result");}
  } catch(error) {
    if(!(error instanceof DecisionError)) throw error;
    flow.monitor?.arm((flow.history?.length??1)-1,null);
    const event={role:"CTA",phase,frame,type:"review_fallback",reason:error.message,
      fallback:phase==="plan"?"original_plan":"original_proposal"};
    flow.log(event);
    console.warn("CTA review unavailable",event);
    return null;
  }
}

export async function plan(flow:Flow,view:View) {
  const {ask,critic,log}=flow;
  const hold=critic?3:2;
  let plan="",advice="PASS";
  let planReview:Review|null=null;
  const submit=(needsReview:boolean):Submit=>async p=>{
    const previousPlan=plan;
    plan=p.command;
    if(previousPlan && previousPlan!==plan) flow.monitor?.planChanged();
    log({globalPlan:plan,...(previousPlan?{previousPlan,phase:"revise",advice}:{phase:"plan"})});
    if(needsReview && critic){
      const result=await review(flow,view,plan,hold+1);
      if(result===null) return {data:{...goalProgress(view),phase:"propose",plan,commands:view.commands}};
      advice=result.advice;
      planReview=result.review;
      log({planningRound:1,plan,advice,review:planReview,watch:result.watch});
      if(advice!=="PASS") return {data:{...goalProgress(view),phase:"revise",plan,advice:planReview??advice}};
    }
    return {data:{...goalProgress(view),phase:"propose",plan,commands:view.commands}};
  };
  await ask("TASK","plan",view,view.frame,hold+(critic?2:0),submit(true));
  if(advice!=="PASS") await ask("TASK","revise",{...view,plan,advice:planReview??advice},view.frame,hold,submit(false));
  return plan;
}

export async function choose(flow:Flow,view:View,plan:string) {
  const {ask,critic,log,execute}=flow;
  let proposal="",first="",action:string|undefined,advice="PASS";
  let assessment:Review|null=null;
  let wakeup:Wakeup|undefined;
  const dialogue:{proposal:string;advice:string;review:Review|null}[]=[];
  const submit=(phase:"propose"|"decide"):Submit=>{
    const handle:Submit=async p=>{
      if(phase==="propose"){
        first=p.command;
        proposal=[p.reason,first].filter(Boolean).join("\n");
        wakeup=flow.monitor?.check(flow.history??[view]);
        if(critic && (!wakeup || wakeup.triggered_by.length>0)){
          const result=await review(flow,view,plan,1,p,wakeup);
          if(result!==null) {
            assessment=result.review && result.watch?{...result.review,watch:result.watch}:result.review;
            advice=result.advice;
            dialogue.push({proposal,...result});
            log({frame:view.frame,round:1,plan,proposal,...result,wakeup});
            if(advice!=="PASS") return {data:{...goalProgress(view),phase:"decide",executed:false,
              proposal:result.review?{command:p.command,reason:p.reason}:proposal,
              advice:result.review??advice,plan,commands:view.commands}};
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
      flow.monitor?.planChanged();
      plan=next;
    };
    return handle;
  };
  await ask("TASK","propose",{...view,plan},view.frame,critic?2:0,submit("propose"));
  if(advice!=="PASS") await ask("TASK","decide",{...view,plan,proposal,advice:assessment??advice},view.frame,0,submit("decide"));
  if(action===undefined) throw Error("Missing execution");
  return {proposal,dialogue,action,plan,wakeup,originalCommand:first,review:assessment,correctionCandidate:action!==first};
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
