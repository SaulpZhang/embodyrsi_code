import {Type} from "typebox";
import type {View} from "./harness.ts";

// Each verdict opens a new window. Only history entries appended by THOR count.
const count = (description:string)=>Type.Optional(Type.Integer({minimum:1,description}));
const flag = (description:string)=>Type.Optional(Type.Boolean({description}));
export const watchSchema=Type.Object({
  after_steps:count("Wake after N executed actions."),
  consecutive_failures:count("Wake after N consecutive unsuccessful actions."),
  repeated_action:count("Wake after N consecutive identical executed commands."),
  no_progress:count("Wake after N actions without a goal count increase."),
  progress_regression:flag("Wake on any goal count decrease."),
  progress_change:flag("Wake on any goal count change."),
  inventory_change:flag("Wake when held items change."),
  plan_change:flag("Wake when TASK revises the plan.")
},{additionalProperties:false,description:"Choose your next wake-up conditions. Any one triggers. {} sleeps until reflection."});

export type Watch=Partial<Record<"after_steps"|"consecutive_failures"|"repeated_action"|"no_progress",number>
  & Record<"progress_regression"|"progress_change"|"inventory_change"|"plan_change",boolean>>;
export function parseWatch(value:unknown):Watch {
  if(!value || typeof value!=="object" || Array.isArray(value)) throw Error("Supply watch as an object.");
  for(const [k,v] of Object.entries(value)){
    const rule=watchSchema.properties[k as keyof Watch];
    if(!Object.hasOwn(watchSchema.properties,k) ||
        (rule.type==="integer" ? typeof v!=="number" || !Number.isSafeInteger(v) || v<1 : typeof v!=="boolean"))
      throw Error("Invalid watch condition: "+k);
  }
  return {...value};
}

export type Wakeup={
  last_review_step:number;
  steps_since_review:number;
  triggered_by:string[];
  previous_watch:Watch|null;
};

// State belongs to one episode, never to the evolving harness. Recompute streaks
// from completed observations only. History[0] is the initial observation.
export class Monitor {
  private start=0;
  private watch:Watch|null=null;
  private changed=false;
  planChanged(){this.changed=true;}
  arm(step:number,watch:Watch|null){
    this.start=step;
    this.watch=watch;
    this.changed=false;
  }
  check(history:View[]):Wakeup {
    const w=this.watch, reasons:string[]=[];
    const n=history.length-1-this.start;
    if(!w) reasons.push("review_unavailable");
    else {
      if(w.after_steps && n>=w.after_steps) reasons.push("after_steps");
      if(w.plan_change && this.changed) reasons.push("plan_change");
      let failures=0,repeats=0,flat=0;
      for(let i=this.start+1;i<history.length;i++){
        const a=history[i-1], b=history[i];
        const gain=b.goal_conditions_met-a.goal_conditions_met;
        failures=b.success?0:failures+1;
        repeats=i>this.start+1 && a.previous===b.previous ? repeats+1 : 1;
        flat=gain>0?0:flat+1;
        if(w.consecutive_failures && failures===w.consecutive_failures) reasons.push("consecutive_failures");
        if(w.repeated_action && repeats===w.repeated_action) reasons.push("repeated_action");
        if(w.no_progress && flat===w.no_progress) reasons.push("no_progress");
        if(w.progress_regression && gain<0) reasons.push("progress_regression");
        if(w.progress_change && gain!==0) reasons.push("progress_change");
        if(w.inventory_change && JSON.stringify(a.held)!==JSON.stringify(b.held)) reasons.push("inventory_change");
      }
    }
    return {last_review_step:this.start,steps_since_review:n,triggered_by:[...new Set(reasons)],previous_watch:w};
  }
}
