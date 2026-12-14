import {Monitor} from "./watch.ts";
import {blockSize,learners,skillChanges,usageFor} from "./evolution.ts";
import {interventionLog,reflectionInput,type Intervention} from "./reviews.ts";
import {normalizeSkillNames} from "./skill-names.ts";
import {snapshot} from "./native.ts";
import {chownSync,readdirSync,lstatSync} from "node:fs";
import { restore, materialize, goalProgress, type GoalProgress, type View } from "./harness.ts";
import { DecisionError, episodeRecorder, plan, choose, type Ask } from "./protocol.ts";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { config, mind, type Role } from "./agents.ts";
import assert from "node:assert/strict";

type State = GoalProgress & { game:string; frame:string; instruction:string; commands:string[];
  feedback:string; held:string[]; success:boolean; errorMessage:string; won:boolean };

const cfg = config();
const command = process.argv[2] ?? "run";
const offline = command === "offline";
const test = command !== "run";
if (test) {
  cfg.count = 1;
  cfg.steps = offline ? 1 : 2;
  cfg.calls = 32;
  if (!offline && (!["fixed","full"].includes(cfg.mode) || cfg.split !== "train")) throw Error("smoke requires fixed or full on train");
}

// CCI and batch.sh already reserve a single directory for their whole batch.
if (test || (!process.env.EMBODY_CONFIG && !process.env.EMBODY_ATTEMPT)) {
  const group = cfg.mode === "solo" ? "full" : cfg.mode;
  const source = ["runs", cfg.name, group, "harness.json"].join("/");
  cfg.name = execFileSync("python", ["src/run_name.py", cfg.mode, cfg.split], {encoding:"utf8"}).trim();
  console.log("output=runs/" + cfg.name);
  if (!test && cfg.mode !== "fixed" && existsSync(source)) {
    const target = ["runs", cfg.name, group].join("/");
    mkdirSync(target);
    copyFileSync(source, target + "/harness.json");
  }
}

async function episode(index:number) {
  const started=performance.now();
  const legacy=process.env.EMBODY_LEGACY_REVIEW==="1";
  const active=learners(cfg.mode,cfg.split,offline || cfg.frozenEval,index);
  const learn=active.length>0;
  const maintenance=learn && (index+1)%blockSize===0;
  const group = "runs/" + cfg.name + "/" + (cfg.mode === "solo" ? "full" : cfg.mode);
  const batchId=!test && cfg.count===1 ? process.env.EMBODY_ATTEMPT : undefined;
  if(batchId && !/^[0-9a-f-]{36}$/.test(batchId)) throw Error("Invalid attempt id");
  const dir = group + "/" + [command,cfg.mode,cfg.split,index,batchId||randomUUID()].join("-");
  mkdirSync(dir,{recursive:true});
  if(!batchId) writeFileSync(dir+"/attempt.json",JSON.stringify({index,mode:cfg.mode,split:cfg.split}),{flag:"wx"});
  const checkpoint = group + "/harness.json";
  const initial = !offline && cfg.mode!=="fixed" && existsSync(checkpoint)
    ? JSON.parse(readFileSync(checkpoint,"utf8")) : undefined;
  if (!offline && !learn && cfg.mode!=="fixed" && !initial) throw Error("Missing checkpoint "+checkpoint);
  const notes = {TASK:restore(initial?.TASK),CTA:restore(initial?.CTA)};
  console.log("Episode", dir);
  const record = episodeRecorder(dir);
  const interventions:Intervention[]=[];
  const readSkills={TASK:new Set<string>(),CTA:new Set<string>()};
  const logAgent=(event:object)=>{
    record(event);
    if("skillRead" in event && typeof event.skillRead==="string" && "role" in event &&
       (event.role==="TASK" || event.role==="CTA")) readSkills[event.role].add(event.skillRead);
  };
  record({index, learners:active,skillMaintenance:maintenance,split:cfg.split, mode:cfg.mode, task:cfg.TASK.id, cta:cfg.CTA?.id,
    ...(cfg.CTA?{reviewMode:cfg.adaptive?"adaptive":"always"}:{}),
    inputFiles:Object.fromEntries(Object.entries(notes).map(([k,v])=>[k,Object.keys(v.files)])), maxSteps:cfg.steps, maxCalls:Number.isFinite(cfg.calls)?cfg.calls:"unlimited"});
  const history:View[]=[];
  const budget={calls:0,tokens:0,limit:cfg.calls};
  const agents = {
    TASK:offline ? undefined : await mind("TASK",cfg,notes.TASK,dir,history,active.includes("TASK"),budget,logAgent),
    CTA:!offline && cfg.CTA ? await mind("CTA",cfg,notes.CTA,dir,history,active.includes("CTA"),budget,logAgent) : undefined
  };
  let steps=0;
  let reserve=active.length;
  const left=()=>budget.limit-budget.calls-reserve;
  const ask:Ask=(role,phase,input,frame,hold=0,update)=>agents[role]!.ask(phase,input,frame,left()-hold,update);

  const child = spawn("python",["src/world.py",cfg.split,String(index),dir],
    {stdio:["pipe","pipe","inherit"],detached:true});
  // A dead Unity process can close stdin between two observations. Let
  // observe() detect EOF instead of terminating Node on an unhandled EPIPE.
  child.stdin.on("error",error=>{
    if((error as NodeJS.ErrnoException).code!=="EPIPE") throw error;
  });
  const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const closed = new Promise(resolve => child.once("close",resolve));
  const kill = () => {
    if (child.pid && child.exitCode === null && !child.signalCode) {
      try { process.kill(-child.pid,"SIGKILL"); } catch { /* already gone */ }
    }
  };
  async function observe(startup=false) {
    const timer = setTimeout(kill,180000);
    try {
      while(true) {
        const line = await lines.next();
        if (line.done) throw Error("THOR exited or timed out before observation");
        const message=JSON.parse(line.value);
        if(startup && message.type==="thor_startup_progress") {
          timer.refresh();
          console.log("THOR startup",message.stage,message.completed ?? "");
          continue;
        }
        const state:State=message;
        record(state);
        return state;
      }
    } finally {clearTimeout(timer);}
  }
  try {
    let state = await observe(true);
    console.log("Goal",state.instruction);
    let previous="";
    const view=():View=>({...goalProgress(state),frame:state.frame,instruction:state.instruction,commands:state.commands,
      won:state.won,done:state.won || steps>=cfg.steps,feedback:state.feedback,held:state.held,success:state.success,errorMessage:state.errorMessage,previous});
    history.push(view());
    const execute=async(action:string)=>{
      previous=action;
      child.stdin.write(JSON.stringify(action)+"\n");
      steps++;
      state=await observe();
      const next=view();
      console.log("THOR",steps,JSON.stringify({action,success:next.success,feedback:next.feedback,
        error:next.errorMessage,held:next.held,progress:[next.goal_conditions_met,next.goal_conditions_total],won:next.won}));
      history.push(next);
      return next;
    };
    const monitor=cfg.adaptive && agents.CTA?new Monitor():undefined;
    const flow={ask,history,critic:!!agents.CTA,log:record,execute,monitor};
    const perStep=agents.CTA?3:2;
    if(!offline && left()<(agents.CTA?6:3)) throw Error("Insufficient MAX_CALLS for planning and one step");
    let globalPlan=offline?"":await plan(flow,view());
    while(!state.won && steps<cfg.steps && (offline || left()>=perStep)) {
      const before=state.frame;
      const decision=offline?{action:state.commands.find(c=>c.startsWith("go to "))!,plan:globalPlan}:await choose(flow,view(),globalPlan);
      globalPlan=decision.plan;
      if(offline) await execute(decision.action);
      if(agents.CTA && "originalCommand" in decision) {
        interventions.push({step:steps,original_proposal:decision.originalCommand,review:decision.review,wakeup:decision.wakeup,
          final_action:decision.action,action_changed:decision.correctionCandidate,
          before:history[steps-1],after:history[steps]});
      }
      record({before,...decision,...goalProgress(state),after:state.frame,success:state.success,errorMessage:state.errorMessage,won:state.won});
      if(offline) {
        assert(state.success);
        assert(!readFileSync(dir+"/"+before).equals(readFileSync(dir+"/"+state.frame)));
      }
    }
    child.stdin.end();
    const reviews=interventionLog(interventions,state.won);
    if(agents.CTA && !legacy) writeFileSync(dir+"/interventions.json",JSON.stringify(reviews,null,2));
    if (learn) {
      // mind() materializes temporary defaults even for a frozen peer. Only
      // promote files from the roles that are learning on this manifest index.
      const updated={TASK:restore(initial?.TASK),CTA:restore(initial?.CTA)};
      for(const role of active) {
        reserve--;
        const usage=usageFor(notes[role],readSkills[role],state.won);
        try {
          await ask(role,"reflect",{...goalProgress(state),previous,plan:globalPlan,won:state.won,
            success:state.success,errorMessage:state.errorMessage,steps,
            ...(legacy?{}:{skill_maintenance_due:maintenance,skills_read:[...readSkills[role]],
              ...(maintenance?{skill_read_outcomes:usage}:{})}),
            ...(role==="CTA" && !legacy ? {interventions:reflectionInput(reviews),
                ...(monitor?{initial_watch:interventions[0]?.wakeup?.previous_watch,
                  executed_steps:steps,remaining_watch:monitor.check(history)}:{})} :
              {trajectory:history.map(x=>[x.previous,x.success,x.held])})},state.frame);
          updated[role]=snapshot(role);
        } catch(error) {
          if(!(error instanceof DecisionError) && !(error instanceof Error && error.message==="Workspace exceeds 64 MiB")) throw error;
          // Discard partial edits for this role only. Preserve the verified environment outcome.
          updated[role]=restore(initial?.[role]);
          record({role,phase:"reflect",type:"reflection_rollback",reason:error.message});
          console.warn(role,"reflection rolled back",error.message);
          continue;
        }
        for(const change of normalizeSkillNames(updated[role])) {
          const type=change.reason ? "skill_name_warning" : "skill_directory_renamed";
          record({role,phase:"reflect",type,...change});
          console.log(role,type,JSON.stringify(change));
        }
        if(!legacy){
          const retained=Object.entries(usage).filter(([path])=>notes[role].files[path]===updated[role].files[path]);
          if(retained.length) updated[role].skillUsage=Object.fromEntries(retained);
          record({type:"skill_changes",role,maintenance,...skillChanges(notes[role],updated[role])});
        }
        materialize(dir+"/"+role+"/next",updated[role]);
      }
      writeFileSync(dir+"/updated.json",JSON.stringify(updated,null,2),{flush:true});
      writeFileSync(dir+"/checkpoint.tmp",JSON.stringify(updated,null,2));
      renameSync(dir+"/checkpoint.tmp",checkpoint);
    }
    if (test) assert(steps > 0);
    const summary = {elapsed_seconds:(performance.now()-started)/1000,game:state.game,steps,calls:budget.calls,tokens:budget.tokens,won:state.won};
    record(summary);
    if (process.env.EMBODY_CONFIG && !test) {
      // Commit only after reflection, both snapshots and the environment result.
      const state = process.env.EMBODY_PROGRESS_FILE ?? "runs/"+cfg.name+"/state.json";
      const checkpointHash = learn ? createHash("sha256").update(readFileSync(dir+"/updated.json")).digest("hex") : null;
      const progress = {next:index+1, attempt:dir.split("/").at(-1), game:summary.game, checkpointHash};
      writeFileSync(state+".tmp",JSON.stringify(progress),{flush:true});
      renameSync(state+".tmp",state);
    }
    console.log(summary);
  } catch(error) {
    if(error instanceof DecisionError && history.length && !test && process.env.EMBODY_CONFIG) {
      const failure={type:"decision_failed",index,instruction:history[0].instruction,reason:error.message};
      record(failure);
      writeFileSync(dir+"/decision-failure.json",JSON.stringify(failure),{flag:"wx",flush:true});
    }
    throw error;
  } finally {
    child.stdin.end();
    const timer = setTimeout(kill,8000);
    await closed;
    clearTimeout(timer);
    await agents.TASK?.dispose();
    await agents.CTA?.dispose();
  }
}
function handBack(path:string) {
  const stat=lstatSync(path);
  if(stat.isSymbolicLink()) return;
  if(stat.isDirectory()) for(const name of readdirSync(path)) handBack(path+"/"+name);
  if(stat.uid===0) chownSync(path,Number(process.env.HOST_UID),Number(process.env.HOST_GID));
}
try {
  if(!test && cfg.swanMode==="online") {
    const init=spawnSync("/opt/swan/bin/python",["src/metrics.py","runs/"+cfg.name,cfg.mode,cfg.swanProject,"prepare"],{stdio:"inherit"});
    if(init.status!==0) throw Error("SwanLab run preparation failed");
  }
  for(let i=0;i<cfg.count;i++) {
    try {
      await episode(cfg.start+i);
    } finally {
      if(!test && cfg.swanMode!=="disabled") {
        const result=spawnSync("/opt/swan/bin/python",["src/metrics.py","runs/"+cfg.name,cfg.mode,cfg.swanProject,cfg.swanMode],{stdio:"inherit"});
        if(result.status!==0) console.warn("SwanLab update failed. Episode saved; next update will rebuild the dashboard.",result.error);
      }
    }
  }
} finally {
  const root="runs/"+cfg.name;
  if(process.env.HOST_UID && existsSync(root)) handBack(root);
}
