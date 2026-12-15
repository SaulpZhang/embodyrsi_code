import assert from "node:assert/strict";
import {dualModes,learners,skillChanges,usageFor} from "./evolution.ts";
import {parseReview,reviewInput,reviewTool,interventionLog,reflectionInput,type Review} from "./reviews.ts";
import {choose} from "./protocol.ts";

const train=(mode:string,i=0)=>learners(mode,"train",false,i);
assert.deepEqual(train("full"),["TASK","CTA"]);
assert.deepEqual(train("full_task"),["TASK"]);
assert.deepEqual(train("full_cta"),["CTA"]);
assert.deepEqual(train("evolving"),["TASK"]);
assert.deepEqual(train("fixed"),[]);
assert.deepEqual(train("solo"),[]);
for(const i of [0,19,20,20,39,40,139])
  assert.deepEqual(train("full_alternating",i),[i%40<20?"TASK":"CTA"]);
for(const mode of [...dualModes,"evolving"]){
  assert.deepEqual(learners(mode,"train",true,19),[]);
  for(const split of ["valid_seen","valid_unseen"]) assert.deepEqual(learners(mode,split,false,20),[]);
}
const skills=(a:string,b:string)=>({files:{"skills/a/SKILL.md":a,["skills/"+b+"/SKILL.md"]:"test"}});
assert.deepEqual(skillChanges(skills("old","b"),skills("new","c")),{
  added:["skills/c/SKILL.md"],removed:["skills/b/SKILL.md"],revised:["skills/a/SKILL.md"]});

const example=skills("old","b");
const first=usageFor(example,new Set(["/work/skills/a/SKILL.md","./skills/a/SKILL.md"]),false);
assert.deepEqual(first,{"skills/a/SKILL.md":{episodes:1,wins:0}});
assert.deepEqual(usageFor({...example,skillUsage:first},new Set(["skills/a/SKILL.md"]),true),
  {"skills/a/SKILL.md":{episodes:2,wins:1}});
const pass={decision:"PASS"} as const;
assert.deepEqual(parseReview(pass),pass);
for (const invalid of [null, "PASS", {decision:"STOP"}, {...pass,suggestion:"look"},
  {decision:"SUGGEST",problem:"problem",evidence:" ",suggestion:"look"}])
  assert.throws(()=>parseReview(invalid));
let saved:Review|undefined;
const tool=reviewTool(r=>{saved=r;});
const suggest={decision:"SUGGEST",problem:"missing precondition",evidence:"door closed",suggestion:"open the door"} as const;
const done=await tool.execute("id",suggest,undefined,undefined,{} as any);
assert(done.terminate);
assert.deepEqual(saved,suggest);

const command="put soapbottle 1 in/on toilet 1";
const initial={previous:"",held:[],success:true,frame:"0000.png",goal_conditions_met:0,
  goal_conditions_total:1,won:false,instruction:"place soap bottle",commands:["look","go to toilet 1"]};
const observed={...initial,previous:"go to toilet 1",feedback:"You arrive.",held:["SoapBottle"],frame:"0007.png",
  commands:[command,"look"]};
const p={command,reason:"place bottle",callId:"task"};
const empty=reviewInput(initial,[initial],"goal");
assert.deepEqual(empty.executed_history,[]);
const request=reviewInput(observed,[initial,observed],"goal",p);
assert.equal(request.current_state.won,false);
assert.deepEqual(request.current_state.held,["SoapBottle"]);
assert.deepEqual(request.executed_history.map(x=>x.command),["go to toilet 1"]);
assert.equal(request.executed_history[0].action_success,true);
assert(!("success" in request.executed_history[0]));
assert.equal(request.pending_proposal.executed,false);
assert.equal(request.pending_proposal.command,command);
assert(!("success" in request));
const long=reviewInput(observed,[initial,...Array(16).fill(observed)],"goal",p);
assert.equal(long.executed_count,16);
assert.deepEqual(long.executed_history.map(x=>x.step),[9,10,11,12,13,14,15,16]);

const rows=interventionLog([suggest,pass,null].map((review,i)=>({
  step:i+1,original_proposal:i?"look":command,review,action_changed:!i,final_action:"look",
  before:observed,after:observed
})),false);
assert.deepEqual(rows.map(r=>r.subsequent_repeated_actions),[2,1,0]);
assert.deepEqual(reflectionInput(rows).map(x=>x.decision),["SUGGEST","PASS","UNAVAILABLE"]);
assert.equal(reflectionInput(rows)[0].evidence,suggest.evidence);
assert.equal(reflectionInput(rows)[0].outcome,"You arrive.");
assert.equal(rows[0].success,true);
assert.equal(reflectionInput(rows)[0].action_success,true);
assert(!("success" in reflectionInput(rows)[0]));
assert.equal(rows[0].episode_won,false);
assert.equal(rows[0].action_changed,true);
const executed:string[]=[];
const logs:any[]=[];
await choose({critic:true,history:[initial,observed],log:e=>logs.push(e),
  ask:async(role,phase,input,frame,hold,submit)=>{
    if(role==="CTA")return '{"decision":"SUGGEST"}';
    await submit!(p);
    return command;
  },execute:async c=>{executed.push(c);return observed;}},observed,"goal");
assert.deepEqual(executed,[command]);
assert.equal(logs.filter(x=>x.type==="review_fallback").length,1);
const old=process.env.EMBODY_LEGACY_REVIEW;
try {
  process.env.EMBODY_LEGACY_REVIEW="1";
  const result=await choose({critic:true,log:()=>{},execute:async()=>observed,
    ask:async(role,phase,input,frame,hold,submit)=>{
      if(role==="CTA"){
        assert("proposal" in input && !("pending_proposal" in input));
        return "Try a different method";
      }
      await submit!({...p,command:phase==="decide"?"look":command});
      return command;
    }},observed,"goal");
  assert.equal(result.action,"look");
  assert.equal(result.dialogue[0].advice,"Try a different method");
} finally {
  if(old===undefined) delete process.env.EMBODY_LEGACY_REVIEW;
  else process.env.EMBODY_LEGACY_REVIEW=old;
}
console.log("PASS role schedules, structured reviews, history isolation, intervention outcomes and malformed review fallback");
