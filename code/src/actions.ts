import { Type } from "typebox";
import type { ToolDefinition } from "@mariozechner/pi-coding-agent";
import type { View } from "./harness.ts";

export const actionNames=new Set(["alfworld_action"]);
export type Proposal={command:string; reason:string; callId:string; updatedPlan?:string};
type SubmitTool=(proposal:Proposal)=>Promise<Array<{type:"text";text:string}|{type:"image";mimeType:string;data:string}>>;
export function actionTools(history:View[], submit:SubmitTool):ToolDefinition[] {
  return [{name:"alfworld_action",label:"ALFWorld action",
    description:"Execute one current command. Check executed, success, feedback and the new image. If held for review, reconsider the advice first.",
    parameters:Type.Object({
      command:Type.String({description:"Copy one exact entry from the latest observation's commands, including numbers."}),
      reason:Type.Optional(Type.String({description:"Brief evidence for this proposal."})),
      updatedPlan:Type.Optional(Type.String({description:"Complete revised plan if needed."}))
    },{additionalProperties:false}),
    async execute(callId:string,args:any) {
      const {command}=args;
      const options=history.at(-1)?.commands ?? [];
      if (!options.includes(command)) {
        // Pi forwards the exception message to the model as an error tool result.
        throw Error(JSON.stringify({
          executed:false,success:false,command,
          errorMessage:"Unavailable action. Copy one exact entry from commands.",
          commands:options
        }));
      }
      const content=await submit({command,reason:args.reason??"",callId,updatedPlan:args.updatedPlan?.trim()});
      return {content,
        details:{command,callId},terminate:true};
    }}];
}

export function actionPayload(body:Record<string,any>,commands:string[],actionOnly:boolean) {
  // Changing the schema invalidates the cached prefix before the conversation.
  // execute() validates the command against the latest observation.
  const tools=(body.tools ?? []).filter((t:any)=>!actionOnly || actionNames.has(t.function.name));
  if (!commands.length || !tools.some((t:any)=>actionNames.has(t.function.name))) throw Error("No legal environment action");
  body.tools=tools;
  body.tool_choice="required";
  body.parallel_tool_calls=false;
}

export function planTool(submit:SubmitTool):ToolDefinition {
  return {name:"set_plan",label:"Global plan",description:"Record your complete initial or revised plan without moving.",
    parameters:Type.Object({plan:Type.String({minLength:1})},{additionalProperties:false}),
    async execute(callId:string,args:any){
      const command=args.plan.trim();
      if(!command) throw Error("Empty plan");
      return {content:await submit({command,callId,reason:""}),details:{callId},terminate:true};
    }};
}

// Pi's OpenAI adapter splits tool images into an extra synthetic user turn.
// Restore the image to its originating tool_call_id for multimodal vLLM.
export function inlineToolImages(messages:any[]){
  for(let i=1;i<messages.length;i++){
    const m=messages[i],prev=messages[i-1];
    if(prev.role!=="tool" || m.role!=="user" || !Array.isArray(m.content) ||
       m.content[0]?.text!=="Attached image(s) from tool result:" ||
       !m.content.slice(1).every((p:any)=>p.type==="image_url")) continue;
    if(messages[i-2]?.role==="tool") continue; // ambiguous parallel results
    prev.content=[{type:"text",text:prev.content},...m.content.slice(1)];
    messages.splice(i--,1);
  }
}
