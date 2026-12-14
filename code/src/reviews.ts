import {Type} from "typebox";
import type {ToolDefinition} from "@mariozechner/pi-coding-agent";
import type {Proposal} from "./actions.ts";
import {goalProgress,type View} from "./harness.ts";
import {parseWatch,watchSchema,type Watch,type Wakeup} from "./watch.ts";

export type Review = ({decision:"PASS"} | {
  decision:"SUGGEST"; problem:string; evidence:string; suggestion:string
}) & {watch?:Watch};

export function parseReview(value:unknown,adaptive=false):Review {
  if(!value || typeof value!=="object") throw Error("Submit a review object.");
  const v=value as Record<string,unknown>;
  const schedule=adaptive?{watch:parseWatch(v.watch)}:{};
  if(v.decision==="PASS" && Object.keys(v).length===(adaptive?2:1)) return {decision:"PASS",...schedule};
  if(v.decision!=="SUGGEST") throw Error("Omit advice fields for PASS. For advice use SUGGEST.");
  function field(k:string){
    const s=v[k];
    if(typeof s!=="string" || !s.trim()) throw Error("SUGGEST requires a nonblank "+k+".");
    return s.trim();
  }
  return {decision:"SUGGEST",problem:field("problem"),evidence:field("evidence"),suggestion:field("suggestion"),...schedule};
}

export function reviewTool(save:(review:Review)=>void,adaptive=false):ToolDefinition {
  return {name:"review_action",label:"Submit CTA review",
    description:adaptive
      ? "Review the pending plan or proposal. Always set watch for your next wake-up. PASS needs decision and watch only. SUGGEST also requires problem, evidence and one suggestion."
      :"Finish the review of the proposed plan or unexecuted action. PASS needs only decision. SUGGEST requires problem, evidence and one suggestion. Never executes an action.",
    parameters:Type.Object({
      ...(adaptive?{watch:watchSchema}:{}),
      decision:Type.Union([Type.Literal("PASS"),Type.Literal("SUGGEST")]),
      problem:Type.Optional(Type.String({minLength:1,description:"Specific risk in this proposal."})),
      evidence:Type.Optional(Type.String({minLength:1,description:"Observed fact from the goal, current frame or executed history."})),
      suggestion:Type.Optional(Type.String({minLength:1,description:"One concrete alternative for TASK."}))
    },{additionalProperties:false}),
    async execute(callId,args){
      const review=parseReview(args,adaptive);
      save(review);
      return {content:[{type:"text",text:JSON.stringify({reviewRecorded:true})}],details:{callId,review},terminate:true};
    }};
}

function outcome(v:View,step:number) {
  return {step,command:v.previous,success:v.success,feedback:v.feedback,error:v.errorMessage,
    held:v.held,...goalProgress(v),won:v.won};
}

export function reviewInput(view:View,history:View[],plan:string,proposal?:Proposal,wakeup?:Wakeup) {
  // history[0] is the initial observation. Plans and proposals never enter this array.
  const count=Math.max(0,history.length-1);
  const start=wakeup?wakeup.last_review_step+1:Math.max(1,count-7);
  return {
    task:{instruction:view.instruction},frame:view.frame,
    current_state:{held:view.held,...goalProgress(view),won:view.won,done:view.done},
    executed_count:count,
    ...(wakeup?{wakeup}:{}),
    executed_history:history.slice(start).map((v,i)=>{
      const row=outcome(v,start+i);
      // Keep every command and count. Full descriptions remain available via history.
      if(wakeup && wakeup.steps_since_review>8) return {...row,feedback:row.feedback?.slice(0,120),error:row.error?.slice(0,80)};
      return row;
    }),
    available_commands:view.commands,
    pending_proposal:proposal
      ? {kind:"action",executed:false,command:proposal.command,reason:proposal.reason}
      : {kind:"plan",executed:false},
    global_plan:plan
  };
}

export type Intervention={
  step:number; original_proposal:string; review:Review | null; final_action:string;
  action_changed:boolean; before:View; after:View; wakeup?:Wakeup;
};

export function interventionLog(rows:Intervention[],won:boolean) {
  return rows.map((r,i)=>{
    let repeats=0;
    while(rows[i+1+repeats]?.final_action===r.final_action) repeats++;
    const awake=r.wakeup && r.wakeup.triggered_by.length>0;
    const end=awake ? rows.findIndex((v,j)=>j>i && v.wakeup?.triggered_by.length) : -1;
    const window=awake ? rows.slice(i,end<0?undefined:end) : [];
    return {step:r.step,original_proposal:r.original_proposal,
      ...(r.wakeup?{wakeup:r.wakeup}:{}),
      ...(awake?{subsequent_outcome:{
        steps_observed:window.length,successful_actions:window.filter(x=>x.after.success).length,
        failed_actions:window.filter(x=>!x.after.success).length,
        progress_gain:window.at(-1)!.after.goal_conditions_met-r.before.goal_conditions_met
      }}:{}),
      review:r.review??{decision:r.wakeup && !awake?"SLEEP":"UNAVAILABLE"},final_action:r.final_action,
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
      ...(r.wakeup?.triggered_by.length?{triggers:r.wakeup.triggered_by,
        steps_since_review:r.wakeup.steps_since_review,next_watch:"watch" in v?v.watch:null,
        subsequent_outcome:r.subsequent_outcome}:{}),
      ...("suggestion" in v ? {problem:clip(v.problem,64),evidence:clip(v.evidence,80),
        suggestion:clip(v.suggestion,100)}:{}),
      changed:r.action_changed,executed:clip(r.final_action,90),success:r.success,
      outcome:clip(r.error||r.feedback||"",80),
      progress:[r.progress_before,r.progress_after,r.total],repeats:r.subsequent_repeated_actions};
  });
}
