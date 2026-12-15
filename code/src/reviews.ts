import {Type} from "typebox";
import type {ToolDefinition} from "@mariozechner/pi-coding-agent";
import type {Proposal} from "./actions.ts";
import {goalProgress,type View} from "./harness.ts";

export type Review = {decision:"PASS"} | {
  decision:"SUGGEST"; problem:string; evidence:string; suggestion:string
};

export function parseReview(value:unknown):Review {
  if(!value || typeof value!=="object") throw Error("Submit a review object.");
  const v=value as Record<string,unknown>;
  if(v.decision==="PASS" && Object.keys(v).length===1) return {decision:"PASS"};
  if(v.decision!=="SUGGEST") throw Error("PASS takes no other fields. For advice use SUGGEST.");
  function field(k:string){
    const s=v[k];
    if(typeof s!=="string" || !s.trim()) throw Error("SUGGEST requires a nonblank "+k+".");
    return s.trim();
  }
  return {decision:"SUGGEST",problem:field("problem"),evidence:field("evidence"),suggestion:field("suggestion")};
}

export function reviewTool(save:(review:Review)=>void):ToolDefinition {
  return {name:"review_action",label:"Submit CTA review",
    description:"Finish the review of the proposed plan or unexecuted action. PASS needs only decision. SUGGEST requires problem, evidence and one suggestion. Never executes an action.",
    parameters:Type.Object({
      decision:Type.Union([Type.Literal("PASS"),Type.Literal("SUGGEST")]),
      problem:Type.Optional(Type.String({minLength:1,description:"Specific risk in this proposal."})),
      evidence:Type.Optional(Type.String({minLength:1,description:"Observed fact from the goal, current frame or executed history."})),
      suggestion:Type.Optional(Type.String({minLength:1,description:"One concrete alternative for TASK."}))
    },{additionalProperties:false}),
    async execute(callId,args){
      const review=parseReview(args);
      save(review);
      return {content:[{type:"text",text:JSON.stringify({reviewRecorded:true})}],details:{callId,review},terminate:true};
    }};
}

function outcome(v:View,step:number) {
  return {step,command:v.previous,action_success:v.success,feedback:v.feedback,error:v.errorMessage,
    held:v.held,...goalProgress(v),won:v.won};
}

export function reviewInput(view:View,history:View[],plan:string,proposal?:Proposal) {
  // history[0] is the initial observation. Plans and proposals never enter this array.
  const count=Math.max(0,history.length-1);
  const start=Math.max(1,count-7);
  return {
    task:{instruction:view.instruction},frame:view.frame,
    current_state:{held:view.held,...goalProgress(view),won:view.won,done:view.done},
    executed_count:count,
    executed_history:history.slice(start).map((v,i)=>outcome(v,start+i)),
    available_commands:view.commands,
    pending_proposal:proposal
      ? {kind:"action",executed:false,command:proposal.command,reason:proposal.reason}
      : {kind:"plan",executed:false},
    global_plan:plan
  };
}

export type Intervention={
  step:number; original_proposal:string; review:Review | null; final_action:string;
  action_changed:boolean; before:View; after:View;
};

export function interventionLog(rows:Intervention[],won:boolean) {
  return rows.map((r,i)=>{
    let repeats=0;
    while(rows[i+1+repeats]?.final_action===r.final_action) repeats++;
    return {step:r.step,original_proposal:r.original_proposal,
      review:r.review??{decision:"UNAVAILABLE"},final_action:r.final_action,
      action_changed:r.action_changed,progress_before:r.before.goal_conditions_met,
      progress_after:r.after.goal_conditions_met,total:r.after.goal_conditions_total,
      success:r.after.success,feedback:r.after.feedback,error:r.after.errorMessage,
      held:r.after.held,subsequent_repeated_actions:repeats,episode_won:won};
  });
}

// Keep every step (including PASS and unavailable reviews). Limit long free text
// only in the reflection request. history(index=step) retains the exact details.
export function reflectionInput(records:ReturnType<typeof interventionLog>) {
  const clip=(s:string,n:number)=>s.length>n?s.slice(0,n)+"…":s;
  return records.map(r=>{
    const v=r.review;
    return {step:r.step,original:clip(r.original_proposal,90),decision:v.decision,
      ...("suggestion" in v ? {problem:clip(v.problem,64),evidence:clip(v.evidence,80),
        suggestion:clip(v.suggestion,100)}:{}),
      changed:r.action_changed,executed:clip(r.final_action,90),action_success:r.success,
      outcome:clip(r.error||r.feedback||"",80),
      progress:[r.progress_before,r.progress_after,r.total],repeats:r.subsequent_repeated_actions};
  });
}
