import { Type } from "typebox";
import type { ToolDefinition } from "@mariozechner/pi-coding-agent";
import type { View } from "./harness.ts";

const nav = {
  MoveAhead:"Advance one step.", RotateLeft:"Turn left.", RotateRight:"Turn right.",
  LookUp:"Tilt the camera up.", LookDown:"Tilt the camera down."
};
const interactions = {
  PickupObject:"Pick up a visible object.", PutObject:"Place the held object in/on a receptacle.",
  OpenObject:"Open a closed object.", CloseObject:"Close an open object.",
  ToggleObjectOn:"Turn a device on.", ToggleObjectOff:"Turn a device off."
};
export const actionNames=new Set([...Object.keys(nav),...Object.keys(interactions)]);
export type Proposal={command:string; reason:string; callId:string; updatedPlan?:string};
export function actionTools(history:View[], submit:(proposal:Proposal)=>void):ToolDefinition[] {
  return Object.entries({...nav,...interactions}).map(([name,description])=>{
    const target=name==="PutObject"?"receptacleId":Object.hasOwn(interactions,name)?"objectId":"";
    const reason=Type.Optional(Type.String({description:"Brief evidence for this proposal."}));
    const updatedPlan=Type.Optional(Type.String({description:"Complete revised global plan if needed. Omit to keep the current plan."}));
    const parameters=Type.Object(target ? {
      [target]:Type.String({description:"Exact visible instance label from commands, e.g. Mug#8."}),reason,updatedPlan
    } : {reason,updatedPlan},{additionalProperties:false});
    return {name,label:name,description:description+" Submit one action to the controller.",
      parameters, async execute(callId:string,args:any) {
        const command=target ? name+" "+args[target] : name;
        const options=history.at(-1)?.commands ?? [];
        if (!options.includes(command)) throw Error("Unavailable action "+command+". Choose from: "+options.join(", "));
        submit({command,reason:args.reason??"",callId,updatedPlan:args.updatedPlan?.trim()});
        return {content:[{type:"text" as const,text:"Proposed "+command+". Not executed. Check the next observation for the actual action and result."}],
          details:{command,callId},terminate:true};
      }};
  });
}

// Offer only legal instance labels. Validate again inside execute, independently of the model.
export function actionPayload(body:Record<string,any>,commands:string[],actionOnly:boolean) {
  const tools=[];
  for (const tool of body.tools ?? []) {
    const f=tool.function;
    if (!actionNames.has(f.name)) {
      if (!actionOnly) tools.push(tool);
      continue;
    }
    const labels=commands.filter(c=>c.startsWith(f.name+" ")).map(c=>c.slice(f.name.length+1));
    if (!labels.length && !commands.includes(f.name)) continue;
    const copy=structuredClone(tool);
    if (labels.length) {
      const key=f.name==="PutObject"?"receptacleId":"objectId";
      copy.function.parameters.properties[key].enum=labels;
    }
    tools.push(copy);
  }
  if (!tools.some(t=>actionNames.has(t.function.name))) throw Error("No legal environment action");
  body.tools=tools;
  body.tool_choice="required";
  body.parallel_tool_calls=false;
}
