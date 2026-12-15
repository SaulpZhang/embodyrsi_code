import { readFileSync, existsSync } from "node:fs";
import {nativeTools} from "./native.ts";
import type {Role} from "./agents.ts";
export { restore,materialize,type Harness } from "./native.ts";
import { Type } from "typebox";
import type { ToolDefinition } from "@mariozechner/pi-coding-agent";

export type GoalProgress = {goal_conditions_met:number; goal_conditions_total:number};
export function goalProgress({goal_conditions_met,goal_conditions_total}:GoalProgress) {
  return {goal_conditions_met,goal_conditions_total};
}
export type View = GoalProgress & {frame:string; instruction:string; commands:string[]; held:string[];
  won?:boolean; done?:boolean; feedback?:string; success:boolean; errorMessage?:string; previous:string};
export function toolsFor(dir:string,history:View[],role:Role) {
  const list=nativeTools(role);
  list.push({name:"history",label:"Interaction history",description:"Inspect plans, critiques, proposals, changes, executed actions, outcomes, goal counts and held items. Optional zero-based observation index.",
    parameters:Type.Object({index:Type.Optional(Type.Integer({minimum:0}))}),async execute(_,p:any) {
      if(p.index!==undefined && !history[p.index]) throw Error("Unknown observation");
      const file=dir+"/events.jsonl";
      const events=existsSync(file)?readFileSync(file,"utf8").trim().split("\n").filter(Boolean).map(x=>JSON.parse(x)):[];
      const planning=events.filter(e=>e.planningRound||e.globalPlan);
      const observations=history.map((view,i)=>{
        const {frame,previous,held,success,feedback,errorMessage}=view;
        const event=events.find(e=>e.after===frame);
        const {success:action_success,...fields}=event??{};
        const decision=event?{...fields,action_success}:undefined;
        return {i,previous,held,action_success:success,won:view.won,feedback,errorMessage,...goalProgress(view),decision,reviews:events.filter(e=>e.frame===frame&&e.round)};
      }).filter(x=>p.index===undefined||x.i===p.index);
      return {content:[{type:"text",text:JSON.stringify({planning,observations})}],details:{}};
    }});
  list.push({name:"inspect_scene",label:"Inspect RGB",description:"Retrieve a previous or current RGB image and available actions by zero-based observation index.",
    parameters:Type.Object({index:Type.Integer({minimum:0})}), async execute(_,p:any){
      const view = history[p.index];
      if (!view) throw Error("Unknown observation");
      const {success,...observation}=view;
      return {content:[{type:"text",text:JSON.stringify({...observation,action_success:success})},{type:"image",mimeType:"image/png",
        data:readFileSync(dir+"/"+view.frame,"base64")}],details:{index:p.index}};
    }});
  return list;
}
