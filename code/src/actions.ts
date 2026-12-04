import { Type } from "typebox";
import type { ToolDefinition } from "@mariozechner/pi-coding-agent";
import type { View } from "./harness.ts";

export const actionNames=new Set(["alfworld_action"]);
export type Proposal={command:string; reason:string; callId:string; updatedPlan?:string};
export function actionTools(history:View[], submit:(proposal:Proposal)=>void):ToolDefinition[] {
  return [{name:"alfworld_action",label:"ALFWorld action",
    description:"Submit one exact high-level command from the current ALFWorld observation.",
    parameters:Type.Object({
      command:Type.String({description:"Copy an entire option from commands, including numbers."}),
      reason:Type.Optional(Type.String({description:"Brief evidence for this proposal."})),
      updatedPlan:Type.Optional(Type.String({description:"Complete revised plan if needed."}))
    },{additionalProperties:false}),
    async execute(callId:string,args:any) {
      const {command}=args;
      const options=history.at(-1)?.commands ?? [];
      if (!options.includes(command)) throw Error("Unavailable action "+command+". Choose from: "+options.join(", "));
      submit({command,reason:args.reason??"",callId,updatedPlan:args.updatedPlan?.trim()});
      return {content:[{type:"text" as const,text:"Proposed "+command+". Check the next observation for the actual result."}],
        details:{command,callId},terminate:true};
    }}];
}

export function actionPayload(body:Record<string,any>,commands:string[],actionOnly:boolean) {
  const tools=[];
  for (const tool of body.tools ?? []) {
    if (!actionNames.has(tool.function.name)) {
      if (!actionOnly) tools.push(tool);
      continue;
    }
    const copy=structuredClone(tool);
    copy.function.parameters.properties.command.enum=[...commands];
    tools.push(copy);
  }
  if (!commands.length || !tools.some(t=>actionNames.has(t.function.name))) throw Error("No legal environment action");
  body.tools=tools;
  body.tool_choice="required";
  body.parallel_tool_calls=false;
}
