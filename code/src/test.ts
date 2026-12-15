import "./reviews.test.ts";
import "./skill-names.test.ts";
import "./actions.test.ts";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { DecisionError, episodeRecorder, plan, choose, type Ask } from "./protocol.ts";
import { toolsFor, restore, materialize } from "./harness.ts";
import { config, mind } from "./agents.ts";

const root=mkdtempSync((process.env.TMPDIR||"/tmp")+"/embody-");
const view={goal_conditions_met:0,goal_conditions_total:3,won:false,frame:"0000.png",instruction:"Find a mug",held:[],success:true,previous:"",
  commands:["go to desk 1","go to shelf 1"]};
const calls:string[]=[];
const pass=JSON.stringify({decision:"PASS"});
const suggest=(suggestion:string)=>({decision:"SUGGEST",problem:"missing step",evidence:"image",suggestion});
function script(replies:string[]) {
  calls.length=0;
  const ask:Ask=async (role,phase,input,frame,hold,submit)=>{
    calls.push(role+"."+phase);
    const reply=replies.shift();
    assert(reply);
    if(submit) await submit({command:reply.split("\n").at(-1)!,callId:"mock",reason:""});
    return role==="CTA" ? reply==="PASS"?pass:JSON.stringify(suggest(reply)) : reply;
  };
  return {ask,critic:true,log:()=>{},execute:async()=>view};
}
assert.equal(await plan(script(["find","check goal","find and verify"]),view),"find and verify");
assert.deepEqual(calls,["TASK.plan","CTA.plan","TASK.revise"]);
const a=await choose(script(["go to desk 1","look right","I agree\ngo to shelf 1"]),view,"find");
assert(a.correctionCandidate && a.action==="go to shelf 1");
const accepted=await choose(script(["go to desk 1","PASS"]),view,"find");
assert.equal(calls.length,2);
assert.equal(accepted.dialogue[0].advice,"PASS");
const b=await choose(script(["go to desk 1","right","go to desk 1"]),view,"find");
assert.equal(b.action,"go to desk 1");
assert(!b.correctionCandidate);
assert.deepEqual(calls,["TASK.propose","CTA.review","TASK.decide"]);
for(const critic of [true,false]) {
  for(const command of ["  move mug 2 to box 1  ","unlisted",""]) {
    const submitted:string[]=[];
    const flow={...script(critic?["proposal","reconsider",command || "reason\n"]:[command || "reason\n"]),
      critic,execute:async(raw:string)=>{submitted.push(raw);return view;}};
    const result=await choose(flow,{...view,commands:[]},"find");
    assert.deepEqual(submitted,[command]);
    assert.equal(result.action,command);
  }
}
const c=await choose({...script(["go to desk 1"]),critic:false},view,"find");
assert.equal(c.dialogue.length,0);
assert.deepEqual(calls,["TASK.propose"]);

assert.equal(await plan(script(["keep plan","PASS"]),view),"keep plan");
assert.deepEqual(calls,["TASK.plan","CTA.plan"]);
const actor=restore("Verify all subgoals."),critic=restore();
import {box,snapshot} from "./native.ts";
materialize(box("TASK"),actor,"TASK");
materialize(box("CTA"),critic,"CTA");
const tools=toolsFor(root,[view],"TASK");
const invoke=async(name:string,args:object,role="TASK")=>(role==="TASK"?tools:toolsFor(root,[view],"CTA")).find(t=>t.name===name)!.execute("test",args,undefined,undefined,{} as any);
const txt=async(name:string,args:object,role="TASK")=>(await invoke(name,args,role)).content.map((c:any)=>c.text).join("");
await invoke("write",{path:"note.md",content:"private-marker"});
const edit=tools.find(t=>t.name==="edit")!;
const change={oldText:"private-marker",newText:"updated-marker"};
await invoke("edit","edits" in (edit.parameters as any).properties?{path:"note.md",edits:[change]}:{path:"note.md",...change});
assert.match(await txt("read",{path:"note.md"}),/updated-marker/);
assert.match(await txt("grep",{pattern:"updated-marker",path:"."}),/note.md/);
assert.match(await txt("find",{pattern:"*.md",path:"."}),/note.md/);
assert.match(await txt("ls",{path:"."}),/note.md/);
await assert.rejects(invoke("read",{path:"note.md"},"CTA"));
await assert.rejects(invoke("read",{path:"/app/package.json"}));
for(const role of ["TASK","CTA"]) {
  const command="set -e; test ! -e /app/.env; test ! -e /app; test ! -e /opt/alfworld; test ! -e /proc/1; test ! -e /opt/boxes; test $(id -u) -ne 0; python -c 'import socket; socket.socket()' 2>/dev/null && exit 1; echo isolated; python -c 'print(12*7)'";
  assert.match(await txt("bash",{command},role),/isolated\s+84/);
}
await invoke("bash",{command:"ln -s /app/.env badlink; mkdir -p skills/broken; echo test > skills/broken/SKILL.md"});
const skillPath="skills/second/SKILL.md";
for(const role of ["TASK","CTA"] as const) {
  await invoke("write",{path:skillPath,content:
    "---\nname: second\ndescription: "+role+" procedure\n---\n"+role+" private body"},role);
}
const criticNext=snapshot("CTA");
await invoke("write",{path:"PLAN.md",content:"old episode"});
const next=snapshot("TASK");
assert(!("PLAN.md" in next.files));
assert(!("PLAN.md" in restore({files:{"PLAN.md":"b2xk"}}).files));
assert(!("badlink" in next.files));
assert(!("note.md" in snapshot("CTA").files));
materialize(box("TASK"),next,"TASK");
assert.match(await txt("read",{path:"note.md"}),/updated-marker/);
const observations=JSON.parse(await txt("history",{})).observations;
assert.equal(observations.length,1);
assert.equal(observations[0].goal_conditions_met,0);
assert.equal(observations[0].goal_conditions_total,3);
writeFileSync(root+"/0000.png",Buffer.from("image fixture"));
assert.equal((await invoke("inspect_scene",{index:0})).content[1].type,"image");
await assert.rejects(invoke("inspect_scene",{index:1}),/Unknown observation/);
{
  const after={...view,frame:"0001.png",previous:"go to desk 1"};
  writeFileSync(root+"/0001.png",Buffer.from("image fixture"));
  writeFileSync(root+"/events.jsonl",JSON.stringify({after:after.frame,success:true,won:false}));
  const lookup=toolsFor(root,[view,after],"CTA");
  for(const name of ["history","inspect_scene"]){
    const reply=await lookup.find(t=>t.name===name)!.execute("test",{index:1},undefined,undefined,{} as any);
    const data=JSON.parse((reply.content[0] as any).text);
    const result=name==="history"?data.observations[0]:data;
    assert.equal(result.action_success,true);
    assert.equal(result.won,false);
    assert(!("success" in result));
    if(name==="history"){
      assert.equal(result.decision.action_success,true);
      assert(!("success" in result.decision));
    }
  }
}
console.log("PASS 7 native tools, chroot, syscall filter, snapshots and scene access");
assert.throws(()=>config(root+"/missing"),/ENOENT/);
writeFileSync(root+"/.env",["EXPERIMENT=unit","MODE=full","SPLIT=train","START=0","EPISODES=1",
  "MAX_CALLS=10","MAX_STEPS=1","TASK_THINKING=true","CTA_THINKING=true","TASK_MODEL=modelA","CTA_MODEL=modelB",
  "TASK_BASE_URL=http://localhost:8000/v1","CTA_BASE_URL=http://localhost:8001/v1"].join("\n"));
const cfg=config(root+"/.env");
writeFileSync(root+"/.env",readFileSync(root+"/.env","utf8").replace("MAX_CALLS=10","MAX_CALLS=unlimited"));
assert.equal(config(root+"/.env").calls,Infinity);
assert.notEqual(cfg.TASK.id,cfg.CTA!.id);
const events:any[]=[];
const session=await mind("TASK",cfg,next,root,[view],false,{calls:0,tokens:0,limit:4},e=>events.push(e));
assert.deepEqual(events[0].skills.sort(),["experience","second"]);
assert(events[0].skillDiagnostics.some((d:any)=>d.path.endsWith("/broken/SKILL.md")));
assert(!events[0].tools.includes("develop_tool"));
await session.dispose();
console.log("PASS planning, feedback, final authority, baselines, private memory, sandbox, reload, frozen skills, config");

// Real Pi compaction and persistent sessions, with deterministic local SSE replies.
import { createServer } from "node:http";
import { once } from "node:events";
import { readdirSync } from "node:fs";
const payloads:string[]=[];
const requests:{model:string;thinking:boolean;capped:boolean}[]=[];
let turns=0;
let overflow=false;
let interaction=false;
let forceLength=false;
let truncateTurns=0;
let forceEmpty=false;
let repeatTool="";
let direct=false;
let skillTrial=false;
const draft=(name:string)=>({subgoals:[name],currentFocus:"Search",observedConstraints:[]});
const server=createServer(async (req,res)=>{
  assert(!req.headers["x-embody-local-trace"]);
  let raw="";
  for await (const part of req) raw+=part;
  const body=JSON.parse(raw);
  const summary=JSON.stringify(body.messages).includes("<conversation>");
  if (!summary) requests.push({model:body.model,thinking:body.chat_template_kwargs?.enable_thinking,
    capped:!("max_tokens" in body) && body.max_completion_tokens===12288 && body.temperature===0.7 && body.repetition_penalty===1.05});
  if (!summary) {turns++;payloads.push(JSON.stringify(body.messages));}
  const answer=interaction?"CHECK_RIGHT_MARKER":summary?"SUMMARY_MARKER":"PASS";
  const input=overflow && !summary ? 35345 : turns===10 && !summary?25000:1000;
  if(!summary) overflow=false;
  res.writeHead(200,{"Content-Type":"text/event-stream"});
  if(skillTrial && (turns===1 || body.model==="modelA")){
    const name=turns===1?"read":"set_plan";
    assert(body.tools.some((t:any)=>t.function.name===name));
    const args=name==="read"?{path:"/work/"+skillPath}:{plan:draft("Use skill")};
    const delta={role:"assistant",tool_calls:[{index:0,type:"function",id:"skill_"+turns,
      function:{name,arguments:JSON.stringify(args)}}]};
    res.write("data: "+JSON.stringify({model:body.model,choices:[{index:0,delta,finish_reason:"tool_calls"}]})+"\n\n");
    res.end("data: [DONE]\n\n");return;
  }
  if(truncateTurns>0 && !summary) { truncateTurns--; forceLength=true; }
  if(forceLength || forceEmpty) {
    const finish_reason=forceLength?"length":"stop";
    forceLength=false;forceEmpty=false;
    for(const choice of [{index:0,delta:{role:"assistant",content:"  "},finish_reason:null},{index:0,delta:{},finish_reason}])
      res.write("data: "+JSON.stringify({model:body.model,choices:[choice]})+"\n\n");
    res.end("data: [DONE]\n\n");return;
  }
  if (!summary && input!==35345 && body.model==="modelB" && body.tools?.some((t:any)=>t.function.name==="review_action")) {
    assert.equal(body.tool_choice,"required");
    assert.equal(body.parallel_tool_calls,false);
    const args=interaction?suggest("CHECK_RIGHT_MARKER"):{decision:"PASS"};
    const delta={role:"assistant",tool_calls:[{index:0,type:"function",id:"review_"+turns,
      function:{name:"review_action",arguments:JSON.stringify(args)}}]};
    for(const choice of [{index:0,delta,finish_reason:null},{index:0,delta:{},finish_reason:"tool_calls"}])
      res.write("data: "+JSON.stringify({model:body.model,choices:[choice],usage:{prompt_tokens:input,completion_tokens:1,total_tokens:input+1}})+"\n\n");
    res.end("data: [DONE]\n\n");return;
  }
  if (repeatTool && body.tool_choice==="none") direct=true;
  if ((interaction && body.model==="modelA") || (repeatTool && !direct && turns<=4)) {
    const revise=interaction && (turns===1 || turns===4);
    const name=interaction?(revise?"update_plan":"alfworld_action"):repeatTool;
    if(interaction) assert(body.tools.some((t:any)=>t.function.name===name));
    const args=revise?{plan:draft(turns===1?"PLAN_ONE":"PLAN_TWO"),reason:"new evidence"}:
      interaction?{command:turns===2?"go to desk 1":"go to shelf 1",reason:"visible"}:
      repeatTool==="bash"?{command:"pwd; id -u"}:{};
    const delta={role:"assistant",tool_calls:[{index:0,type:"function",id:"call_"+turns,
      function:{name,arguments:JSON.stringify(args)}}]};
    for(const choice of [{index:0,delta,finish_reason:null},{index:0,delta:{},finish_reason:"tool_calls"}])
      res.write("data: "+JSON.stringify({model:body.model,choices:[choice]})+"\n\n");
    res.end("data: [DONE]\n\n");
    return;
  }
  for(const choice of [
    {index:0,delta:{role:"assistant",content:answer},finish_reason:null},
    {index:0,delta:{},finish_reason:"stop"}
  ]) res.write("data: "+JSON.stringify({model:body.model,choices:[choice],
    usage:{prompt_tokens:input,completion_tokens:1,total_tokens:input+1}})+"\n\n");
  res.end("data: [DONE]\n\n");
});
server.listen(0,"127.0.0.1");
await once(server,"listening");
try {
  const addr=server.address();
  assert(addr && typeof addr==="object");
  for(const role of ["TASK","CTA"] as const) {
    turns=0;
    payloads.length=0;
    cfg[role]!.baseUrl="http://127.0.0.1:"+addr.port+"/v1";
    const dir=root+"/compact";
    const logs:any[]=[];
    const bot=await mind(role,cfg,restore(),dir,[view],false,{calls:0,tokens:0,limit:15},e=>logs.push(e));
    try {
      for(let i=0;i<11;i++) await bot.ask("reflect",{id:"MARKER_"+i+"_",pad:"x".repeat(8500)},undefined,1);
      assert(payloads[9].includes("MARKER_0_"),"history was cut before threshold");
      assert(logs.some(e=>e.type==="compaction_end" && e.reason==="threshold" &&
        e.result?.summary.includes("SUMMARY_MARKER")));
      assert(payloads[10].includes("SUMMARY_MARKER") && payloads[10].includes("MARKER_9_"));
      assert(!payloads[10].includes("MARKER_0_"));
      const sessions=dir+"/"+role+"/sessions/";
      const data=readFileSync(sessions+readdirSync(sessions)[0],"utf8");
      assert(data.includes("MARKER_0_") && data.includes("SUMMARY_MARKER"));
      console.log("PASS",role,"full history, automatic summary, follow-up, original log");
    } finally {await bot.dispose();}
  }
  for(const role of ["TASK","CTA"]){
    const chat=JSON.parse(readFileSync(root+"/compact/"+role+"/trajectory.json","utf8"));
    assert.equal(chat.messages.filter((m:any)=>m.role==="user").length,11);
    assert.equal(chat.messages.filter((m:any)=>m.role==="assistant").length,11);
    const path=root+"/compact/"+role+"/completions/";
    const calls=readdirSync(path).sort().filter(f=>f.endsWith(".json")).map(f=>JSON.parse(readFileSync(path+f,"utf8")));
    assert(calls.some(c=>c.phase==="compaction" && c.response.choices[0].message.content==="SUMMARY_MARKER"));
  }
  // Reproduce the saved CTA review: HTTP 200/stop above Pi's local window,
  // followed by a successful overflow summary with willRetry=true.
  const overflowEvents:any[]=[];
  const overflowBot=await mind("CTA",cfg,restore(),root+"/overflow",[view],false,
    {calls:0,tokens:0,limit:Infinity},e=>overflowEvents.push(e));
  try {
    turns=0;
    for(let i=0;i<9;i++) await overflowBot.ask("review",{pad:"x".repeat(8500)},undefined,Infinity);
    overflow=true;
    try {
      assert.equal(await overflowBot.ask("review",view,undefined,Infinity),pass);
    } catch(error) {
      assert(error instanceof DecisionError && /compaction failed/.test(error.message));
    }
    assert(overflowEvents.some(e=>e.type==="compaction_end" && e.reason==="overflow" && e.willRetry));
    assert.equal(await overflowBot.ask("review",view,undefined,Infinity),pass);
    // Drop exactly Pi's scheduled continuation. Deliver it late, after the
    // fallback, to check that it cannot issue another model request.
    const originalTimer=globalThis.setTimeout;
    let late:(()=>void)|undefined;
    try {
      globalThis.setTimeout=((callback:()=>void,ms:number,...args:any[])=>{
        if(ms===100 && String(callback).includes("this.agent.continue()")) {
          late=callback;
          return originalTimer(()=>{},0);
        }
        return originalTimer(callback,ms,...args);
      }) as typeof setTimeout;
      overflow=true;
      await assert.rejects(overflowBot.ask("review",view,undefined,Infinity),/did not start/);
    } finally {globalThis.setTimeout=originalTimer;}
    assert(late);
    const beforeLate=turns;
    late();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(turns,beforeLate);
    assert.equal(await overflowBot.ask("review",view,undefined,Infinity),pass);
    console.log("PASS overflow, missing and late continuation, subsequent CTA review");
  } finally {await overflowBot.dispose();}
  skillTrial=true;
  for(const role of ["TASK","CTA"] as const){
    turns=0;payloads.length=0;
    const bot=await mind(role,cfg,role==="TASK"?next:criticNext,root+"/skills-test",
      [view],true,{calls:0,tokens:0,limit:4},()=>{});
    try {
      await bot.ask("plan",view,undefined,2,role==="TASK"?async()=>({data:{phase:"propose"}}):undefined);
      const system=JSON.parse(payloads[0])[0].content;
      assert(system.includes("MUST call read") && system.includes("read the full SKILL.md before deciding"));
      assert(system.includes("<available_skills>") && system.includes("<description>"+role+" procedure</description>"));
      assert(system.includes("<location>/work/"+skillPath+"</location>"));
      assert(!system.includes("private body") && !system.includes("broken/SKILL.md"));
      const other=role==="TASK"?"CTA":"TASK";
      assert(!system.includes(other+" procedure"));
      assert(payloads[1].includes(role+" private body") && !payloads[1].includes(other+" private body"));
      assert.equal(system.includes("Learned procedures"),role==="TASK");
    } finally {await bot.dispose();}
  }
  skillTrial=false;
  console.log("PASS Pi native skill discovery, private same-name skills, planning reads and lazy loading");
  for(const name of ["history","alfworld_action","bash"]) {
    turns=0;direct=false;repeatTool=name;
    const logs:any[]=[];
    const bot=await mind("TASK",cfg,restore(),root+"/repeat-"+name,[view],false,
      {calls:0,tokens:0,limit:Infinity},e=>logs.push(e));
    try {
      await bot.ask("plan",view,undefined,Infinity);
      assert(direct && turns===(name==="alfworld_action"?2:3));
      assert(logs.some(e=>e.type==="direct_answer" && e.tool===name));
      if(name==="bash") assert(payloads.at(-1)!.includes("/work") && payloads.at(-1)!.includes(process.env.EMBODY_UID_BASE||"45001"));
      console.log("PASS loop recovery",name,turns);
    } finally {await bot.dispose();}
  }
  turns=0; interaction=true; direct=false; repeatTool=""; payloads.length=0;
  const budget={calls:0,tokens:0,limit:Infinity};
  const make=async(role:"TASK"|"CTA")=>mind(role,cfg,restore(),root+"/single",[view],false,budget,()=>{});
  const bots={TASK:await make("TASK"),CTA:await make("CTA")};
  const ask:Ask=(role,phase,input,frame,hold,update)=>bots[role].ask(phase,input,undefined,Infinity,update);
  try {
    const executed:string[]=[];
    let current:typeof view & {feedback?:string,previous?:string}=view;
    const history=[view];
    const flow={ask,history,critic:true,log:episodeRecorder(root+"/single"),execute:async(action:string)=>{
      executed.push(action);
      current={...view,previous:action,feedback:"ARRIVED",goal_conditions_met:executed.length===1?1:0};
      history.push(current);
      return current;
    }};
    writeFileSync(root+"/single/0000.png","frame");
    const one=await choose(flow,view,"initial");
    assert.equal(turns,5);
    assert.equal(one.action,"go to shelf 1");
    assert(one.plan.includes("PLAN_TWO") && one.plan.includes(view.instruction));
    assert.equal(one.dialogue.length,1);
    assert(payloads[2].includes("PLAN_ONE"));
    assert(payloads[3].includes("CHECK_RIGHT_MARKER") && payloads[3].includes("go to desk 1"));
    assert(JSON.parse(payloads[3]).some((m:any)=>m.role==="assistant" && m.tool_calls?.length));
    const two=await choose(flow,current,one.plan);
    assert.equal(turns,8);
    assert.deepEqual(executed,["go to shelf 1","go to shelf 1"]);
    const next=JSON.parse(payloads[5]);
    assert.deepEqual(next.map((m:any)=>m.role),["system","user",...Array(4).fill(["assistant","tool"]).flat()]);
    assert.equal(next.at(-1).content[1].type,"image_url");
    assert(next.at(-1).content[0].text.includes("ARRIVED"));
    // Check the actual Pi request that follows a held alfworld_action.
    const heldTurn=JSON.parse(payloads[3]);
    const response=heldTurn.at(-1);
    const call=heldTurn.at(-2).tool_calls[0];
    assert.equal(call.function.name,"alfworld_action");
    assert.equal(response.role,"tool");
    assert.equal(response.tool_call_id,call.id);
    const held=JSON.parse(response.content);
    assert.deepEqual(held,JSON.parse(next[5].content));
    assert.equal(held.executed,false);
    assert.equal(held.won,false);
    assert.equal(held.source,"CTA");
    assert.equal(held.notice,readFileSync("prompts/task/cta_notice.md","utf8").trim());
    assert.match(held.notice,/accept, modify, or reject/i);
    assert.match(held.notice,/prioritize the environment evidence/i);
    assert(Object.keys(held).indexOf("notice")<Object.keys(held).indexOf("advice"));
    assert.equal(held.advice.decision,"SUGGEST");
    assert.equal(held.advice.suggestion,"CHECK_RIGHT_MARKER");
    const executedData=JSON.parse(next.at(-1).content[0].text);
    assert(!("action_success" in held || "success" in held));
    assert.equal(executedData.executed,true);
    assert.equal(executedData.action_success,true);
    assert.equal(executedData.won,false);
    assert(!("success" in executedData));
    assert(!("notice" in executedData || "source" in executedData || "advice" in executedData));
    console.log("PASS optional CTA notice, pre-action won and matching tool ID only on held action");
    // Actual Pi request bodies: initial Task, CTA review, held proposal, new observation, next CTA.
    for(const [msg,met] of [[next[1],0],[JSON.parse(payloads[2]).at(-1),0],[next[5],0],
                           [next.at(-1),1],[JSON.parse(payloads[6]).at(-1),1]] as const) {
      const text=typeof msg.content==="string"?msg.content:msg.content[0].text;
      const role=msg===next[1]?"task":"cta";
      const prefix=msg.role==="user"?readFileSync("prompts/"+role+"/user_prefix.md","utf8").trim()+"\n\n":"";
      assert(text.startsWith(prefix+"{"));
      if(msg.role==="user") assert(prefix.includes("instruction") && prefix.includes("won=true"));
      const data=JSON.parse(text.slice(prefix.length));
      const state=data.current_state??data;
      assert.equal(state.goal_conditions_met,met);
      assert.equal(state.goal_conditions_total,3);
      if(data.phase==="review"){
        assert.equal(data.pending_proposal.executed,false);
        assert.equal(data.pending_proposal.command,met?"go to shelf 1":"go to desk 1");
        assert.deepEqual(data.available_commands,view.commands);
        assert.equal(data.executed_count,met);
        assert.equal(data.executed_history.at(-1)?.command,met?"go to shelf 1":undefined);
      }
    }
    console.log("PASS Task and CTA receive current native goal counts, including held proposals");
    assert.equal(two.plan,one.plan);
    assert.equal(readFileSync(root+"/single/TASK/PLAN.md","utf8"),two.plan);
    const changes=readFileSync(root+"/single/events.jsonl","utf8").trim().split("\n").map(x=>JSON.parse(x)).filter(e=>e.globalPlan);
    assert.deepEqual(changes.map(e=>e.phase),["propose","decide"]);
    assert.equal(changes[1].previousPlan,changes[0].globalPlan);
    assert.equal(changes[1].reason,"new evidence");
    assert(JSON.stringify(next.at(-1)).includes("PLAN_TWO"));
    assert(JSON.stringify(JSON.parse(payloads[6]).at(-1)).includes("PLAN_TWO"));
    console.log("PASS single CTA review, same Pi context, action revision and dynamic plan propagation");
  } finally {await bots.TASK.dispose();await bots.CTA.dispose();}
  for(const role of ["TASK","CTA"]) {
    const chat=JSON.parse(readFileSync(root+"/single/"+role+"/trajectory.json","utf8"));
    assert.deepEqual(Object.keys(chat),["tools","messages"]);
    assert.equal(chat.messages[0].role,"system");
    assert.equal(chat.messages.filter((m:any)=>m.role==="assistant").length,role==="TASK"?6:2);
    assert.equal(chat.tools.some((t:any)=>t.function.name==="alfworld_action"),role==="TASK");
    if(role==="TASK"){
      const ids=chat.messages.flatMap((m:any)=>m.tool_calls?.map((c:any)=>c.id)??[]);
      assert.equal(ids.length,6);
      assert.deepEqual(ids,chat.messages.filter((m:any)=>m.role==="tool").map((m:any)=>m.tool_call_id));
    }
    const path=root+"/single/"+role+"/completions/";
    const calls=readdirSync(path).sort().filter(f=>f.endsWith(".json")).map(f=>JSON.parse(readFileSync(path+f,"utf8")));
    assert.equal(calls.length,role==="TASK"?6:2);
    assert.deepEqual(calls[0].request.messages,JSON.parse(payloads[role==="TASK"?0:2]));
    const firstText=(messages:any[])=>{
      const content=messages.find(m=>m.role==="user").content;
      return typeof content==="string"?content:content[0].text;
    };
    assert.equal(firstText(chat.messages),firstText(calls[0].request.messages));
    assert(calls.every(c=>c.role===role && c.status==="complete"));
    if(role==="TASK") assert.deepEqual(calls.map(c=>c.response.choices[0].message.tool_calls[0].function.name),["update_plan","alfworld_action","update_plan","alfworld_action","alfworld_action","alfworld_action"]);
    else {
      assert.equal(calls[0].response.choices[0].message.tool_calls[0].function.name,"review_action");
      assert.deepEqual(chat.messages.filter((m:any)=>m.role==="tool").map((m:any)=>m.tool_call_id),["review_3","review_7"]);
    }
  }
  const retryEvents:any[]=[];
  const retryBot=await mind("TASK",cfg,restore(),root+"/retry",[view],false,budget,e=>retryEvents.push(e));
  try {
    turns=0; forceLength=true;
    const result=await retryBot.ask("propose",view,undefined,Infinity,async()=>({data:{executed:true}}));
    assert.equal(result,"visible\ngo to desk 1");
    assert.equal(turns,2);
    assert.equal(retryEvents.filter(e=>e.type==="length_retry").length,1);
    assert.equal(retryEvents.filter(e=>e.proposal).length,1);
    interaction=false; forceEmpty=true;
    assert.equal(await retryBot.ask("plan",view,undefined,Infinity),"PASS");
    assert(retryEvents.some(e=>e.type==="empty_response_retry"));
    console.log("PASS length recovery with one proposal and empty text retry");
  } finally {await retryBot.dispose();}
  const first=JSON.parse(readFileSync(root+"/retry/TASK/completions/00001.json","utf8"));
  assert.equal(first.response.choices[0].finish_reason,"length");
  assert.deepEqual(new Set(requests.map(r=>r.model)),new Set(["modelA","modelB"]));
  assert(requests.every(r=>r.thinking===true && r.capped),JSON.stringify(requests.filter(r=>!r.capped||!r.thinking)));
  console.log("PASS both agents use 12288 cap, temperature 0.7, repetition penalty 1.05 with thinking enabled",requests.length);
  const events:any[]=[];
  const reviewer=await mind("CTA",cfg,restore(),root+"/exhaust",[view],false,budget,e=>events.push(e));
  try {
    turns=0;
    truncateTurns=2;
    assert.equal(await reviewer.ask("review",view,undefined,Infinity),pass);
    assert.deepEqual(requests.slice(-3).map(r=>r.thinking),[true,true,false]);
    const executed:string[]=[];
    const flow={...script(["go to desk 1"]),log:(e:object)=>events.push(e),
      execute:async(cmd:string)=>{executed.push(cmd);return view;}};
    const task=flow.ask;
    flow.ask=(role,phase,input,frame,hold,submit)=>role==="CTA"
      ? reviewer.ask(phase,input,undefined,Infinity) : task(role,phase,input,frame,hold,submit);
    truncateTurns=3;
    const result=await choose(flow,view,"find");
    assert.deepEqual(requests.slice(-3).map(r=>r.thinking),[true,true,false]);
    assert.deepEqual(executed,["go to desk 1"]);
    assert.deepEqual(result.dialogue,[]);
    assert(events.some(e=>e.type==="review_fallback" && e.fallback==="original_proposal"));
    assert.equal(await reviewer.ask("review",view,undefined,Infinity),pass);
    assert.equal(requests.at(-1)?.thinking,true);
    const fail=script(["initial plan"]);
    const submitPlan=fail.ask;
    fail.ask=async(role,...args)=>{if(role==="CTA") throw new DecisionError("truncated");return submitPlan(role,...args);};
    assert.equal(await plan(fail,view),"initial plan");
    const broken=script(["go to desk 1","PASS"]);
    await assert.rejects(choose({...broken,execute:async()=>{throw Error("storage failed");}},view,"find"),/storage failed/);
    console.log("PASS bounded retries, temporary thinking override, original action exactly once, protected execution errors");
  } finally {await reviewer.dispose();}
} finally {server.close();}

import {mergeChunks} from "./completions.ts";
const chunks=[
  {choices:[{index:0,delta:{reasoning_content:"think ",tool_calls:[{index:0,id:"a",function:{name:"act",arguments:"{"}}]}}]},
  {choices:[{index:0,delta:{reasoning_content:"more",tool_calls:[{index:0,function:{arguments:"}"}}]},finish_reason:"tool_calls"}]},
  {choices:[],usage:{total_tokens:19}}];
const merged=mergeChunks(chunks.map(c=>"data: "+JSON.stringify(c)+"\r\n\r\n").join("")+"data: [DONE]\n\n");
assert.equal(merged.choices[0].message.reasoning_content,"think more");
assert.equal(merged.choices[0].message.tool_calls[0].function.arguments,"{}");
assert.equal(merged.usage.total_tokens,19);
console.log("PASS Chat Completions request, response, compaction, retries, tool calls and usage");

import {traceCompletions} from "./completions.ts";
const imageServer=createServer(async(req,res)=>{
  let body="";
  for await(const part of req) body+=part;
  assert(body.includes("data:image/png;base64,"));
  assert(!req.headers["x-embody-local-trace"]);
  res.writeHead(400,{"Content-Type":"application/json"});
  res.end(JSON.stringify({error:{message:"invalid image"}}));
});
imageServer.listen(0,"127.0.0.1");
await once(imageServer,"listening");
const address=imageServer.address();
assert(address && typeof address==="object");
const trace=traceCompletions(root+"/image",()=>({role:"TASK"}));
try {
  const image={type:"image_url",image_url:{url:"data:image/png;base64,YWJj"}};
  const res=await fetch("http://127.0.0.1:"+address.port+"/v1/chat/completions",{
    method:"POST",headers:{...trace.headers,Authorization:"Bearer secret-test-value"},
    body:JSON.stringify({messages:[{role:"user",content:[image,image]}]})});
  await res.text();
} finally {await trace.close();imageServer.close();}
const saved=readFileSync(root+"/image/completions/00001.json","utf8");
assert(!saved.includes("secret-test-value") && !saved.includes("base64,"));
const logged=JSON.parse(saved);
assert.equal(logged.http_status,400);
assert.equal(logged.status,"error");
assert.equal(logged.response.error.message,"invalid image");
assert.equal(readdirSync(root+"/image/completions/images").length,1);
assert.equal(readFileSync(root+"/image/completions/"+logged.request.messages[0].content[0].image_url.url,"utf8"),"abc");
console.log("PASS image references, deduplication, HTTP errors and header exclusion");

import {trajectory} from "./trajectory.ts";
const frameDir=mkdtempSync(root+"/frames-");
const roleDir=mkdtempSync(frameDir+"/TASK-");
const transcript=trajectory(roleDir,"test",[]);
for(const frame of ["0025.png","0028.png","0029.png"]){
  writeFileSync(frameDir+"/"+frame,frame==="0029.png"?"different":"same");
  const prefix=frame==="0025.png"?"":readFileSync("prompts/task/user_prefix.md","utf8").trim()+"\n\n";
  transcript.add({role:"user",content:[{type:"text",text:prefix+JSON.stringify({frame})},
    {type:"image",mimeType:"image/png",data:Buffer.from("same").toString("base64")}]});
}
transcript.save();
const urls=JSON.parse(readFileSync(roleDir+"/trajectory.json","utf8")).messages.slice(1)
  .map((m:any)=>m.content[1].image_url.url);
assert.deepEqual(urls.slice(0,2),["../0025.png","../0028.png"]);
assert.notEqual(urls[2],"../0029.png");
assert.equal(readFileSync(roleDir+"/"+urls[2],"utf8"),"same");
console.log("PASS identical RGB frames retain distinct observation paths; different bytes never relabeled");
