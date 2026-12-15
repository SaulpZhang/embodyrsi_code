import {appendFileSync,renameSync,writeFileSync} from "node:fs";
import type { Role } from "./agents.ts";
import { goalProgress, type View } from "./harness.ts";
import {parseReview,reviewInput,type Review} from "./reviews.ts";
import type { Proposal } from "./actions.ts";

export type Submit={
  (proposal:Proposal):Promise<{data:object;frame?:string}>;
  updatePlan?:(plan:string,reason:string)=>void;
};
export type Ask = (role:Role,phase:string,input:object,frame?:string,hold?:number,
  submit?:Submit)=>Promise<string>;
type Flow = {ask:Ask; history?:View[]; critic:boolean; log:(e:object)=>void; execute:(action:string)=>Promise<View>};
// Only errors identified at the model boundary may bypass a review.
export class DecisionError extends Error {}
// Preserve the original schema when applying a recovery patch to an old runner.
function agentObservation(view:View) {
  if(process.env.EMBODY_LEGACY_REVIEW==="1") return view;
  const {success,...observation}=view;
  return {...observation,action_success:success};
}
async function review(flow:Flow,view:View,plan:string,hold:number,p?:Proposal) {
  const phase=p?"review":"plan";
  const frame=view.frame;
  const legacy=process.env.EMBODY_LEGACY_REVIEW==="1";
  const input=legacy ? {...view,plan,...(p?{proposal:[p.reason,p.command].filter(Boolean).join("\n")}:{})}
    :reviewInput(view,flow.history??[view],plan,p);
  try {
    const reply=await flow.ask("CTA",phase,input,frame,hold);
    if(legacy) {
      if(!reply.trim()) throw new DecisionError("Empty CTA review");
      return {advice:/^(?:\*\*)?PASS(?:\*\*)?[.!]?$/i.test(reply.trim())?"PASS":reply.trim(),review:null};
    }
    try {
      const review=parseReview(JSON.parse(reply));
      return {advice:review.decision==="PASS"?"PASS":JSON.stringify(review),review};
    }
    catch {throw new DecisionError("Missing or invalid review_action result");}
  } catch(error) {
    if(!(error instanceof DecisionError)) throw error;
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
    log({globalPlan:plan,...(previousPlan?{previousPlan,phase:"revise",advice}:{phase:"plan"})});
    if(needsReview && critic){
      const result=await review(flow,view,plan,hold+1);
      if(result===null) return {data:{...goalProgress(view),phase:"propose",plan,commands:view.commands}};
      advice=result.advice;
      planReview=result.review;
      log({planningRound:1,plan,advice,review:planReview});
      if(advice!=="PASS") return {data:{...goalProgress(view),phase:"revise",plan,advice:planReview??advice}};
    }
    return {data:{...goalProgress(view),phase:"propose",plan,commands:view.commands}};
  };
  await ask("TASK","plan",agentObservation(view),view.frame,hold+(critic?2:0),submit(true));
  if(advice!=="PASS") await ask("TASK","revise",{...agentObservation(view),plan,advice:planReview??advice},view.frame,hold,submit(false));
  return plan;
}

export async function choose(flow:Flow,view:View,plan:string) {
  const {ask,critic,log,execute}=flow;
  let proposal="",first="",action:string|undefined,advice="PASS";
  let assessment:Review|null=null;
  const dialogue:{proposal:string;advice:string;review:Review|null}[]=[];
  const submit=(phase:"propose"|"decide"):Submit=>{
    const handle:Submit=async p=>{
      if(phase==="propose"){
        first=p.command;
        proposal=[p.reason,first].filter(Boolean).join("\n");
        if(critic){
          const result=await review(flow,view,plan,1,p);
          if(result!==null) {
            assessment=result.review;
            advice=result.advice;
            dialogue.push({proposal,...result});
            log({frame:view.frame,round:1,plan,proposal,...result});
            if(advice!=="PASS") return {data:{...goalProgress(view),phase:"decide",executed:false,won:view.won??null,
              proposal:assessment?{command:p.command,reason:p.reason}:proposal,
              advice:assessment??advice,plan,commands:view.commands}};
          }
        }
      }
      if(action!==undefined) throw Error("Already executed this step");
      action=p.command;
      const next=await execute(action);
      return {data:{...agentObservation(next),executed:true,phase:next.done?"done":"propose",plan},frame:next.frame};
    };
    handle.updatePlan=(next,reason)=>{
      if(next===plan) return;
      log({frame:view.frame,phase,previousPlan:plan,globalPlan:next,reason});
      plan=next;
    };
    return handle;
  };
  await ask("TASK","propose",{...agentObservation(view),plan},view.frame,critic?2:0,submit("propose"));
  if(advice!=="PASS") await ask("TASK","decide",{...agentObservation(view),plan,proposal,advice:assessment??advice},view.frame,0,submit("decide"));
  if(action===undefined) throw Error("Missing execution");
  return {proposal,dialogue,action,plan,originalCommand:first,review:assessment,correctionCandidate:action!==first};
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
