import {dualModes} from "./evolution.ts";
import {reviewTool,type Review} from "./reviews.ts";
import {createHash} from "node:crypto";
import {trajectory} from "./trajectory.ts";
import {traceCompletions} from "./completions.ts";
import {DecisionError, type Submit} from "./protocol.ts";
import {updatePlanTool,planTool,inlineToolImages,actionNames,actionTools,actionPayload,type Proposal} from "./actions.ts";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { parseEnv } from "node:util";

export type Role = "TASK" | "CTA";
export type Config = ReturnType<typeof config>;

export function config(path = ".env") {
  const env = parseEnv(readFileSync(path, "utf8"));
  // Credentials always come from the live .env. Pin all other run settings.
  if (process.env.EMBODY_CONFIG) Object.assign(env, JSON.parse(readFileSync(process.env.EMBODY_CONFIG,"utf8")));
  function required(k: string) {
    const value = env[k]?.trim();
    if (!value) throw Error("Missing .env field " + k);
    return value;
  }
  function integer(k: string, min = 1) {
    const value = Number(required(k));
    if (!Number.isSafeInteger(value) || value < min) throw Error("Invalid " + k);
    return value;
  }
  const mode = required("MODE"), split = required("SPLIT"), name = required("EXPERIMENT");
  if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw Error("Invalid experiment name");
  if (!dualModes.has(mode) && !["fixed","evolving","solo"].includes(mode)) throw Error("Invalid MODE");
  if (!["train","valid_seen","valid_unseen"].includes(split)) throw Error("Invalid SPLIT");
  const frozenEval = env.FROZEN_EVAL === "true";
  if (mode === "solo" && split === "train" && !frozenEval) throw Error("solo requires an evaluation split");
  function endpoint(role: Role) {
    const baseUrl = required(role + "_BASE_URL");
    if (!/^https?:$/.test(new URL(baseUrl).protocol)) throw Error("Bad endpoint");
    const thinking = env[role + "_THINKING"];
    if (thinking && !["true","false"].includes(thinking)) throw Error("Bad thinking option");
    return {id: required(role + "_MODEL"), baseUrl, key: env[role + "_API_KEY"] || "",
      thinking: thinking ? thinking === "true" : undefined};
  }
  const reviewMode=env.CTA_REVIEW_MODE??"adaptive";
  if(dualModes.has(mode) && !["always","adaptive"].includes(reviewMode)) throw Error("Invalid CTA_REVIEW_MODE");
  const adaptive=dualModes.has(mode) && reviewMode==="adaptive" && process.env.EMBODY_LEGACY_REVIEW!=="1";
  const swanMode=env.SWANLAB_MODE??"local";
  if(!["online","local","disabled"].includes(swanMode)) throw Error("SWANLAB_MODE must be online, local or disabled");
  const sampling={maxOutput:Number(env.MAX_OUTPUT_TOKENS??12288),
    temperature:Number(env.TEMPERATURE??0.7),repetitionPenalty:Number(env.REPETITION_PENALTY??1.05)};
  if(!Number.isSafeInteger(sampling.maxOutput)||sampling.maxOutput<1||sampling.maxOutput>32768 ||
     !(sampling.temperature>=0 && sampling.temperature<=2) ||
     !(sampling.repetitionPenalty>0 && sampling.repetitionPenalty<=2)) throw Error("Invalid sampling parameters");
  return {adaptive,frozenEval,sampling,swanMode,swanProject:env.SWANLAB_PROJECT || "embodyrsi",mode, split, name, start: integer("START",0), count: integer("EPISODES"),
    steps: integer("MAX_STEPS"), calls: required("MAX_CALLS")==="unlimited" ? Infinity : integer("MAX_CALLS"),
    TASK: endpoint("TASK"), CTA: dualModes.has(mode) ? endpoint("CTA") : undefined};
}

import {box} from "./native.ts";
import { resolve } from "node:path";
import { createAgentSession, DefaultResourceLoader, loadSkills, AuthStorage, ModelRegistry,
  SettingsManager, SessionManager } from "@mariozechner/pi-coding-agent";
import { materialize, toolsFor, type View, type Harness } from "./harness.ts";

export type Budget = {calls:number; tokens:number; limit:number};
export async function mind(role:Role, cfg:Config, h:Harness, dir:string, history:View[],
  learn:boolean, budget:Budget, log:(e:object)=>void) {
  const {id,baseUrl,key,thinking} = cfg[role]!;
  const promptDir="prompts/"+role.toLowerCase();
  const templates=Object.fromEntries(readdirSync(promptDir).filter(f=>f.endsWith(".md")).sort()
    .map(f=>[f.slice(0,-3),readFileSync(promptDir+"/"+f,"utf8").trim()]));
  const prompt=(phase:string)=>{
    if(!templates[phase]) throw Error("Missing prompt: "+role+"/"+phase);
    if(role!=="CTA") return templates[phase];
    const adaptive=cfg.adaptive;
    if(phase==="system"){
      const system=templates.system
        .replace("{{history_scope}}",adaptive ? "The list covers all actions since your previous review." : "The list contains up to eight recent steps.")
        .replace("{{review_scope}}",adaptive ? "Review the initial plan, then only proposals presented on wake-up." : "Review each initial plan and each proposed action once.")
        .replace("{{pass_fields}}",adaptive ? "Set watch with every verdict. Use decision PASS without advice" : "Use decision PASS alone");
      return adaptive ? system+"\n\n"+templates.monitor : system;
    }
    if(!adaptive) return templates[phase];
    if(phase==="reflect") return templates.reflect+"\n\n"+templates.timing;
    return templates[phase]+" Choose the next watch object now, including on PASS.";
  };
  const cwd = resolve(dir,role);
  if(!Object.hasOwn(h.files,"AGENTS.md")) h.files["AGENTS.md"]=Buffer.from("# Private notes\n").toString("base64");
  materialize(cwd+"/initial",h);
  materialize(box(role),h,role);
  const skillRoot=cwd+"/initial/skills";
  const instructions=Buffer.from(h.files["AGENTS.md"]??"","base64").toString("utf8");
  const extra=["Your private working directory is /work. Use relative paths.",
    learn?"Regular files persist after training except PLAN.md.":"Changes are temporary for this episode.",
    "Workspace files: "+Object.keys(h.files).filter(p=>!p.startsWith("skills/")).slice(0,100).join(", "),
    "Private AGENTS.md (subordinate to the task and phase rules):",instructions].join("\n");
  const agentDir = cwd+"/pi";
  const authStorage = AuthStorage.inMemory();
  authStorage.setRuntimeApiKey("openai", key || "EMPTY");
  const contextWindow=32768;
  const compaction={enabled:true,reserveTokens:8192,keepRecentTokens:8192};
  const settingsManager = SettingsManager.inMemory({compaction,retry:{enabled:false}});
  const resourceLoader = new DefaultResourceLoader({cwd,agentDir,settingsManager,
    noContextFiles:true,noExtensions:true,noThemes:true,noPromptTemplates:true,
    // Only discover this role's checkpoint, never user or project skills.
    skillsOverride:()=>{
      const result=loadSkills({cwd,agentDir,includeDefaults:false,
        skillPaths:existsSync(skillRoot)?[skillRoot]:[]});
      // Pi advertises paths to read inside the role's chroot.
      const local=(path:string)=>"/work/skills"+path.slice(skillRoot.length);
      return {...result,skills:result.skills.map(s=>({...s,
        filePath:local(s.filePath),baseDir:local(s.baseDir)}))};
    },
    systemPrompt:prompt("system")+"\n"+extra});
  await resourceLoader.reload();
  const {skills,diagnostics}=resourceLoader.getSkills();
  const hasSkills=skills.some(s=>!s.disableModelInvocation);
  const customTools = toolsFor(dir,history,role);
  let pending:Proposal|undefined;
  let selecting=false, reviewing=false;
  let submittedReview:Review|undefined;
  if(role==="CTA" && process.env.EMBODY_LEGACY_REVIEW!=="1") customTools.push(reviewTool(review=>{
    if(!reviewing || submittedReview) throw Error("Only one review per proposal.");
    submittedReview=review;
  },cfg.adaptive));
  let handler:Submit|undefined, failure:unknown;
  const image=(frame:string)=>({type:"image" as const,mimeType:"image/png",data:readFileSync(dir+"/"+frame,"base64")});
  async function submit(proposal:Proposal){
    if(!handler || pending) throw Error("Only one submission per turn");
    pending=proposal;
    if(selecting) console.log(role,phase,proposal.command,"reason:",proposal.reason);
    try{
      const result=await handler(proposal);
      const data=result.data as {phase?:string};
      const format=data.phase && data.phase!=="done"?prompt(data.phase):undefined;
      return [{type:"text" as const,text:JSON.stringify({...data,format})},...(result.frame?[image(result.frame)]:[])];
    } catch(e){
      // Pi normally feeds tool exceptions back to the model. Never retry a
      // possibly executed simulator command or swallow a failed CTA request.
      failure=e;
      return [{type:"text" as const,text:"Episode interrupted during execution."}];
    }
  }
  const goal=()=>history[0].instruction;
  if(role==="TASK") customTools.push(...actionTools(submit),planTool(submit,goal),
    updatePlanTool(goal,(plan,reason)=>{
      if(!handler?.updatePlan || pending || failure) throw Error("Cannot update the plan in this phase.");
      try { handler.updatePlan(plan,reason); latestPlan=plan; }
      catch(e){failure=e;throw e;}
    }));
  let latestPlan:string|undefined;
  let phase = "", compacting=false;
  const trace=traceCompletions(cwd,()=>({role,phase:compacting?"compaction":phase,frame:history.at(-1)?.frame}));
  const {session} = await createAgentSession({
    cwd,agentDir,authStorage,settingsManager,resourceLoader,
    modelRegistry:ModelRegistry.inMemory(authStorage),
    sessionManager:SessionManager.create(cwd,cwd+"/sessions"),
    model:{id,headers:trace.headers,name:id,api:"openai-completions",provider:"openai",baseUrl,
      reasoning:false,input:["text","image"],contextWindow,maxTokens:cfg.sampling.maxOutput,
      cost:{input:0,output:0,cacheRead:0,cacheWrite:0}},
    thinkingLevel:"off",customTools,tools:customTools.map(t=>t.name)
  });
  const digest=(data:unknown)=>createHash("sha256").update(JSON.stringify(data)).digest("hex");
  log({role,session:session.sessionId,promptSha256:digest(templates),
    toolsSha256:digest(customTools.map(({name,description,parameters})=>({name,description,parameters}))),sampling:cfg.sampling,compaction,tools:session.getActiveToolNames(),
    skills:skills.map(s=>s.name),skillDiagnostics:diagnostics});

  const transcript=trajectory(cwd,session.systemPrompt,customTools);
  function flushTranscript(){
    try{transcript.save();}catch(e){console.warn("Trajectory save failed",e);}
  }
  flushTranscript();
  // Pi schedules continue() after overflow compaction and suppresses its rejection.
  // Track dispatch separately from active inference; a slow model has no timer.
  let retryDue=0;
  let autoRunning=false;
  let compressionError="";
  let truncated=false;
  const reads=new Map<string,string>();
  session.subscribe(event=>{
    if (event.type==="message_end") {
      try{transcript.add(event.message);}catch(e){console.warn("Trajectory message failed",e);}
    }
    if (event.type==="agent_end") flushTranscript();
    if (event.type==="compaction_start") {compacting=true; log({role,phase,...event});}
    if (event.type==="compaction_end") {
      compacting=false;
      log({role,phase,...event});
      retryDue=event.willRetry ? performance.now()+5000 : 0;
      compressionError=event.errorMessage || (event.aborted?"Compaction aborted":"");
    }
    if (event.type==="tool_execution_start") {
      log({role,phase,tool:event.toolName,args:event.args});
      const path=event.args?.path;
      if(event.toolName==="read" && typeof path==="string" && path.endsWith("/SKILL.md"))
        reads.set(event.toolCallId,path);
    }
    if(event.type==="tool_execution_end" && reads.has(event.toolCallId)){
      if(!event.isError) log({role,phase,skillRead:reads.get(event.toolCallId)});
      reads.delete(event.toolCallId);
    }
    if (event.type==="tool_execution_end") log({role,phase,tool:event.toolName,error:event.isError,
      feedback:event.isError ? event.result?.content?.[0]?.text : undefined});
    if (event.type==="message_end" && event.message.role==="assistant") {
      truncated=event.message.stopReason==="length";
      budget.tokens+=event.message.usage.totalTokens;
      if(truncated) log({role,phase,type:"length",usage:event.message.usage});
    }
  });
  const continueTurn=session.agent.continue.bind(session.agent);
  session.agent.continue=async ()=>{
    if(!retryDue) {
      if(session.agent.hasQueuedMessages()) await continueTurn();
      return;
    }
    retryDue=0;
    if(pending || submittedReview) return; // Never replay a completed tool submission.
    autoRunning=true;
    try {
      await continueTurn();
    } catch(error) {
      compressionError="Automatic continuation failed: "+String(error);
    } finally {
      autoRunning=false;
    }
  };
  // Count each model turn, including tool follow-ups. Keep the last turn for a text answer.
  const stream = session.agent.streamFn;
  let remaining = 0;
  // Track identical requests within one prompt only. Distinct tools remain unlimited.
  const seen = new Set<string>();
  let answerOnly=false, noThinking=false;

  session.agent.streamFn = (model,context,options)=>{
    if (budget.calls>=budget.limit || remaining<=0) throw Error("Inference budget exhausted");
    const last=context.messages.at(-1);
    if (last?.role==="toolResult") {
      if(reviewing && last.isError && last.toolName==="review_action" && answerOnly)
        throw Error("Invalid CTA verdict after format correction");
      if ((selecting || reviewing) && last.isError) answerOnly=true;
      const assistant=context.messages.findLast(m=>m.role==="assistant");
      if (assistant?.role==="assistant") {
        for (const block of assistant.content) {
          if (block.type!=="toolCall") continue;
          const signature=JSON.stringify([block.name,block.arguments]);
          const invalid=!session.getActiveToolNames().includes(block.name);
          if (invalid || seen.has(signature)) {
            answerOnly=true;
            log({role,phase,tool:block.name,type:"direct_answer",reason:invalid?"unknown_tool":"duplicate_tool"});
          }
          seen.add(signature);
        }
      }
    }
    budget.calls++;
    remaining--;
    return stream(model,context,options);
  };
  session.agent.onPayload = payload=>{
    const body = {...payload as Record<string,unknown>,temperature:cfg.sampling.temperature,repetition_penalty:cfg.sampling.repetitionPenalty} as Record<string,unknown>;
    if(Array.isArray(body.messages)) inlineToolImages(body.messages);
    if(Array.isArray(body.messages)) for(const m of body.messages) {
      if(m.role==="system" && typeof m.content==="string") m.content=m.content.replaceAll(cwd,"/work");
    }
    // vLLM computes the remaining budget after tokenizing the complete multimodal input.
    // Cap output including thinking. vLLM further limits it to free context.
    delete body.max_tokens;
    body.max_completion_tokens=cfg.sampling.maxOutput;
    if (noThinking || thinking!==undefined) body.chat_template_kwargs={enable_thinking:noThinking ? false : thinking};
    if (Array.isArray(body.tools) && !body.tools.length) delete body.tools;
    if ((!remaining || answerOnly) && body.tools) body.tool_choice="none";
    if(reviewing && Array.isArray(body.tools) && body.tools.some(t=>t.function.name==="review_action")) {
      if(!remaining || answerOnly) body.tools=body.tools.filter(t=>t.function.name==="review_action");
      body.tool_choice="required";
      body.parallel_tool_calls=false;
    }
    if(handler && !selecting) {
      if ((!remaining || answerOnly) && Array.isArray(body.tools))
        body.tools=body.tools.filter(t=>t.function.name==="set_plan");
      body.tool_choice="required";
      body.parallel_tool_calls=false;
    }
    if (selecting) {
      // A CTA suggestion may make a different skill relevant before the final action.
      if (phase==="decide" && Array.isArray(body.tools))
        body.tools=body.tools.filter(t=>(hasSkills && t.function.name==="read") || t.function.name==="update_plan" || actionNames.has(t.function.name));
      actionPayload(body,answerOnly || !remaining);
    }
    return body;
  };
  // Pi schedules compaction on agent_end, after the last assistant message.
  // Let its event queue drain before starting another phase or closing the session.
  async function settle() {
    await new Promise<void>(resolve=>setImmediate(resolve));
    while (session.isCompacting || retryDue || autoRunning || session.agent.state.isStreaming) {
      if(retryDue && !session.isCompacting && !session.agent.state.isStreaming && performance.now()>=retryDue) {
        retryDue=0;
        compressionError="Pi did not start its scheduled continuation";
      }
      await new Promise(resolve=>setTimeout(resolve,25));
    }
    if (compressionError) {
      const message=compressionError;
      compressionError="";
      if(failure) throw failure;
      log({role,phase,type:"compaction_failed",message});
      // A tool may have already changed the world. Never replay its submission.
      if(!pending && !submittedReview) throw new DecisionError(role+" compaction failed: "+message);
    }
  }
  return {
    dispose:()=>{flushTranscript();session.dispose();return trace.close();},
    async ask(stage:string,input:object,frame:string|undefined,allowance:number,onSubmit?:Submit) {
      phase=stage;
      noThinking=false;
      latestPlan=undefined;
      handler=onSubmit;
      failure=undefined;
      truncated=false;
      selecting=role==="TASK" && ["propose","decide"].includes(stage);
      pending=undefined;
      reviewing=role==="CTA" && process.env.EMBODY_LEGACY_REVIEW!=="1" && (stage==="plan" || stage==="review");
      submittedReview=undefined;
      seen.clear();
      answerOnly=false;
      session.setActiveToolsByName(customTools.filter(t=>
        t.name==="review_action" ? reviewing :
        t.name==="set_plan" ? !!handler && !selecting : (actionNames.has(t.name) || t.name==="update_plan") ? selecting :
          !handler || selecting || (hasSkills && t.name==="read")
      ).map(t=>t.name));
      remaining=Math.min(Number.isFinite(budget.limit) ? 4 : Infinity,allowance,budget.limit-budget.calls);
      if (remaining<1) throw new DecisionError("No budget for "+phase);
      const start=budget.calls;
      const images=frame && (!handler || stage==="plan")?[image(frame)]:undefined;
      if(handler && stage!=="plan" && session.messages.at(-1)?.role==="toolResult"){
        await continueTurn();
      } else {
        await session.prompt(JSON.stringify({phase,...input,format:prompt(phase)}),
          {images,expandPromptTemplates:false});
      }
      await settle();
      if(failure) throw failure;
      // Pi may already have compacted the last assistant message. Use its recorded stop reason.
      for(let retryIndex=1; !pending && !submittedReview && retryIndex<=2 && remaining>0 && budget.calls<budget.limit; retryIndex++) {
        const last=session.messages.at(-1);
        const empty=stage!=="reflect" && last?.role==="assistant" &&
          last.stopReason==="stop" && !session.getLastAssistantText()?.trim();
        const failed=last?.role==="assistant" && last.stopReason==="error";
        const missing=(handler || reviewing) && last?.role==="assistant" && last.stopReason==="stop";
        if(!truncated && !empty && !failed && !missing) break;
        noThinking=retryIndex===2;
        const type=truncated?"length_retry":empty?"empty_response_retry":failed?"model_error_retry":"missing_submission_retry";
        log({role,phase,frame,type,retryIndex,thinking:noThinking?false:thinking});
        console.warn(role,phase,type,retryIndex,noThinking?"thinking off":"normal");
        answerOnly=true;
        if(!selecting && !handler && !reviewing) session.setActiveToolsByName([]);
        const retry=reviewing ? "Submit your verdict with review_action now." : handler && !selecting ? "Call set_plan with your plan." : selecting
          ? "Your previous generation was truncated. No robot action was executed. Use the current observation to submit one action now. Keep it brief."
          : "Your previous answer was empty or truncated. Return a concise, complete plain-text answer directly. Do not call tools or save it to a file.";
        truncated=false;
        if((handler || reviewing) && session.messages.at(-1)?.role==="assistant" &&
           ["user","toolResult"].includes(session.messages.at(-2)?.role??"")){
          session.agent.state.messages=session.messages.slice(0,-1);
          await continueTurn();
        } else {
          await session.prompt(JSON.stringify({phase,...input,...(latestPlan?{plan:latestPlan}:{}),format:prompt(phase),retry}),
            {images,expandPromptTemplates:false});
        }
        await settle();
        if(failure) throw failure;
      }
      noThinking=false;
      if(submittedReview){
        const review:Review=submittedReview;
        const text=JSON.stringify(review);
        log({role,phase,frame,text,review,calls:budget.calls-start});
        console.log(role,phase,text);
        return text;
      }
      if(reviewing) throw new DecisionError("No review_action submission: "+(session.agent.state.errorMessage || phase));
      if(truncated && !pending) throw new DecisionError(role+" "+phase+" truncated without a complete decision");
      const proposal=pending as Proposal|undefined;
      if (handler && proposal) {
        const text=[proposal.reason,proposal.command].filter(Boolean).join("\n");
        log({role,phase,frame,text,proposal,calls:budget.calls-start});
        if(!selecting) console.log(role,phase,proposal.command);
        return text;
      }
      if (handler || selecting) throw new DecisionError("No tool submission: "+(session.agent.state.errorMessage || phase));
      const msg=session.messages.at(-1);
      if (msg?.role!=="assistant" || ["error","aborted","toolUse"].includes(msg.stopReason))
        throw new DecisionError(role+" "+phase+" failed: "+(msg?.role==="assistant"?msg.errorMessage:"no response"));
      const text= session.getLastAssistantText()?.trim();
      if (!text && stage==="reflect") {
        log({role,phase,type:"empty_reflection",calls:budget.calls-start});
        return "";
      }
      if (!text) throw new DecisionError(role+" empty response");
      log({role,phase,frame,text,calls:budget.calls-start});
      console.log(role,phase,text);
      return text;
    }
  };
}
