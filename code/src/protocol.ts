import type { Role } from "./agents.ts";
import type { View } from "./harness.ts";

export type Ask = (role:Role,phase:string,input:object,frame?:string,hold?:number,
  updatePlan?:(value:string)=>void)=>Promise<string>;
type Flow = {ask:Ask; critic:boolean; log:(e:object)=>void};
function verdict(reply:string) {
  const value=reply.trim();
  if (!value) throw Error("Empty CTA review");
  return /^(?:\*\*)?PASS(?:\*\*)?[.!]?$/i.test(value) ? "PASS" : value;
}

export async function plan({ask,critic,log}:Flow,view:View) {
  const hold=critic?3:2;
  let plan=await ask("TASK","plan",view,view.frame,hold+(critic?2:0));
  if(critic) {
    const advice=verdict(await ask("CTA","plan",{...view,plan},view.frame,hold+1));
    log({planningRound:1,plan,advice});
    if(advice!=="PASS") plan=await ask("TASK","revise",{...view,plan,advice},view.frame,hold);
  }
  log({globalPlan:plan});
  return plan;
}

export async function choose({ask,critic,log}:Flow,view:View,plan:string) {
  const update=(phase:string)=>(value:string)=>{
    const next=value.trim();
    if(!next || next===plan) return;
    log({frame:view.frame,phase,previousPlan:plan,globalPlan:next});
    plan=next;
  };
  const proposal=await ask("TASK","propose",{...view,plan},view.frame,critic?2:0,update("propose"));
  let current=proposal;
  // Keep the one-entry array for compatibility with historical trajectory readers.
  const dialogue:{proposal:string;advice:string}[]=[];
  if(critic) {
    const advice=verdict(await ask("CTA","review",{...view,plan,proposal},view.frame,1));
    dialogue.push({proposal,advice});
    log({frame:view.frame,round:1,plan,proposal,advice});
    if(advice!=="PASS") {
      current=await ask("TASK","decide",{...view,plan,proposal,advice},view.frame,0,update("decide"));
    }
  }
  const last=(s:string)=>s.trim().split("\n").at(-1)!.trim();
  const action=last(current);
  if(!view.commands.includes(action)) throw Error("Invalid Task command: "+action);
  const changed=dialogue.some(t=>t.advice!=="PASS") && last(proposal)!==action;
  return {proposal,dialogue,action,plan,correctionCandidate:changed};
}
