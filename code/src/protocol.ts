import type { Role } from "./agents.ts";
import type { View } from "./harness.ts";
import type { Proposal } from "./actions.ts";

export type Submit=(proposal:Proposal)=>Promise<{data:object;frame?:string}>;
export type Ask = (role:Role,phase:string,input:object,frame?:string,hold?:number,
  submit?:Submit)=>Promise<string>;
type Flow = {ask:Ask; critic:boolean; log:(e:object)=>void; execute:(action:string)=>Promise<View>};
function verdict(reply:string) {
  const value=reply.trim();
  if (!value) throw Error("Empty CTA review");
  return /^(?:\*\*)?PASS(?:\*\*)?[.!]?$/i.test(value) ? "PASS" : value;
}

export async function plan({ask,critic,log}:Flow,view:View) {
  const hold=critic?3:2;
  let plan="",advice="PASS";
  const submit=(review:boolean):Submit=>async p=>{
    plan=p.command;
    if(review && critic){
      advice=verdict(await ask("CTA","plan",{...view,plan},view.frame,hold+1));
      log({planningRound:1,plan,advice});
      if(advice!=="PASS") return {data:{phase:"revise",plan,advice}};
    }
    log({globalPlan:plan});
    return {data:{phase:"propose",plan,commands:view.commands}};
  };
  await ask("TASK","plan",view,view.frame,hold+(critic?2:0),submit(true));
  if(advice!=="PASS") await ask("TASK","revise",{...view,plan,advice},view.frame,hold,submit(false));
  return plan;
}

export async function choose({ask,critic,log,execute}:Flow,view:View,plan:string) {
  let proposal="",first="",action="",advice="PASS";
  const dialogue:{proposal:string;advice:string}[]=[];
  const submit=(phase:"propose"|"decide"):Submit=>async p=>{
    if(!view.commands.includes(p.command)) throw Error("Invalid Task command: "+p.command);
    if(p.updatedPlan && p.updatedPlan!==plan){
      log({frame:view.frame,phase,previousPlan:plan,globalPlan:p.updatedPlan});
      plan=p.updatedPlan;
    }
    if(phase==="propose"){
      first=p.command;
      proposal=[p.reason,first].filter(Boolean).join("\n");
      if(critic){
        advice=verdict(await ask("CTA","review",{...view,plan,proposal},view.frame,1));
        dialogue.push({proposal,advice});
        log({frame:view.frame,round:1,plan,proposal,advice});
        if(advice!=="PASS") return {data:{phase:"decide",executed:false,proposal,advice,plan,commands:view.commands}};
      }
    }
    if(action) throw Error("Already executed this step");
    action=p.command;
    const next=await execute(action);
    return {data:{...next,executed:true,phase:next.done?"done":"propose",plan},frame:next.frame};
  };
  await ask("TASK","propose",{...view,plan},view.frame,critic?2:0,submit("propose"));
  if(advice!=="PASS") await ask("TASK","decide",{...view,plan,proposal,advice},view.frame,0,submit("decide"));
  if(!action) throw Error("Missing execution");
  return {proposal,dialogue,action,plan,correctionCandidate:action!==first};
}
