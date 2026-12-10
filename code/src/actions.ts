import { Type } from "typebox";
import type { ToolDefinition } from "@mariozechner/pi-coding-agent";
import type { View } from "./harness.ts";

export const actionNames=new Set(["alfworld_action"]);
export type Proposal={command:string; reason:string; callId:string};
type SubmitTool=(proposal:Proposal)=>Promise<Array<{type:"text";text:string}|{type:"image";mimeType:string;data:string}>>;
export function actionTools(history:View[], submit:SubmitTool):ToolDefinition[] {
  return [{name:"alfworld_action",label:"ALFWorld action",
    description:"Execute one current command. Check executed, success, feedback and the new image. If held for review, reconsider the advice first.",
    parameters:Type.Object({
      command:Type.String({description:"Copy one exact entry from the latest observation's commands, including numbers."}),
      reason:Type.String({minLength:1,description:"Brief evidence linking the action to the observation and global plan."})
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
      if(typeof args.reason!=="string" || !args.reason.trim()) throw Error("Provide a nonblank reason for this action.");
      const content=await submit({command,reason:args.reason.trim(),callId});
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

const planSchema=Type.Object({
  subgoals:Type.Array(Type.String({minLength:1}),{minItems:1,description:"All subgoals in order. Prefix completed items with [x] and pending ones with [ ]."}),
  currentFocus:Type.String({minLength:1,description:"Current objective within the plan."}),
  observedConstraints:Type.Array(Type.String({minLength:1}),{description:"Verified constraints and discoveries. Use [] if none."})
},{additionalProperties:false});

function line(s:string) {
  if(typeof s!=="string" || !s.trim()) throw Error("Plan entries must be nonblank.");
  return s.trim().replace(/\s+/g," ");
}
export function renderPlan(goal:string,p:{subgoals:string[],currentFocus:string,observedConstraints:string[]}) {
  if(!p.subgoals.length) throw Error("Include at least one subgoal.");
  const items=p.subgoals.map(line).map(s=>"- "+(/^\[[ xX]\]/.test(s)?s:"[ ] "+s));
  const constraints=p.observedConstraints.map(line).map(s=>"- "+s);
  return ["# Global Plan","## Goal",line(goal),"## Subgoals",items.join("\n"),
    "## Current Focus",line(p.currentFocus),"## Observed Constraints",constraints.join("\n")||"None observed."].join("\n\n");
}

export function planTool(submit:SubmitTool,goal:()=>string):ToolDefinition {
  return {name:"set_plan",label:"Global plan",description:"Record the initial plan or its response to the initial review. The environment supplies the goal.",
    parameters:Type.Object({plan:planSchema},{additionalProperties:false}),
    async execute(callId:string,args:any){
      const command=renderPlan(goal(),args.plan);
      return {content:await submit({command,callId,reason:""}),details:{callId},terminate:true};
    }};
}

export function updatePlanTool(goal:()=>string,update:(plan:string,reason:string)=>void):ToolDefinition {
  return {name:"update_plan",label:"Update global plan",
    description:"Revise the complete plan based on evidence. Preserve completed and pending subgoals. No environment step. Follow with an action.",
    parameters:Type.Object({plan:planSchema,reason:Type.String({minLength:1,description:"What changed and why?"})},{additionalProperties:false}),
    async execute(callId:string,args:any){
      const plan=renderPlan(goal(),args.plan);
      update(plan,line(args.reason));
      return {content:[{type:"text",text:JSON.stringify({plan,executed:false,next:"Continue the current phase and submit alfworld_action with a reason."})}],details:{callId}};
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
