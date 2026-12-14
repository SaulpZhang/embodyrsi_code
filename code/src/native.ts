import * as fs from "node:fs";
import {dirname} from "node:path";
import {spawn} from "node:child_process";
import * as pi from "@mariozechner/pi-coding-agent";
import type {Role} from "./agents.ts";

export type Harness={
  files:Record<string,string>;
  skillUsage?:Record<string,{episodes:number;wins:number}>;
};
export function restore(old?:any):Harness {
  if(old?.files) {
    const h=structuredClone(old);
    delete h.files["PLAN.md"];
    return h;
  }
  const files:Record<string,string>=Object.create(null);
  const add=(p:string,s:string)=>files[p]=Buffer.from(s).toString("base64");
  if(old?.memory) add("memory.md",old.memory);
  const skill=typeof old==="string"?old:old?.skill;
  if(skill) add("skills/experience/SKILL.md","---\nname: experience\ndescription: Learned procedures\n---\n"+skill);
  for(const [name,t] of Object.entries<any>(old?.tools??{})) add("tools/"+name+".js",t.code);
  return {files};
}
export const box=(role:Role)=>(process.env.EMBODY_BOX_ROOT||"/opt/boxes")+"/"+role+"/work";
export function materialize(root:string,h:Harness,role?:Role) {
  const uid=Number(process.env.EMBODY_UID_BASE||45001)+(role==="TASK"?0:1);
  if(role) fs.rmSync(root,{recursive:true,force:true});
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  if(role) fs.chownSync(root,uid,uid);
  for(const [p,data] of Object.entries(h.files)) {
    if(p.split("/").some(x=>!x||x==="."||x==="..")) throw Error("Invalid checkpoint path");
    const path=root+"/"+p;
    fs.mkdirSync(dirname(path),{recursive:true});
    fs.writeFileSync(path,Buffer.from(data,"base64"),{flag:"wx"});
    if(role) for(let k=path;k!==root;k=dirname(k)) fs.chownSync(k,uid,uid);
  }
}
export function snapshot(role:Role):Harness {
  const files:Record<string,string>=Object.create(null);
  let size=0;
  function visit(prefix:string) {
    for(const e of fs.readdirSync(box(role)+"/"+prefix,{withFileTypes:true})) {
      const p=prefix+e.name;
      if(p==="PLAN.md") continue;
      if(e.isDirectory()) visit(p+"/");
      else if(e.isFile()) {
        const path=box(role)+"/"+p;
        size+=fs.statSync(path).size;
        if(size>64*1024*1024) throw Error("Workspace exceeds 64 MiB");
        files[p]=fs.readFileSync(path,"base64");
      }
    }
  }
  visit("");
  return {files};
}
export function nativeTools(role:Role):pi.ToolDefinition[] {
  const worker=fs.readFileSync("src/worker.mjs","utf8");
  let queue=Promise.resolve();
  function run(name:string,args:unknown) {
    return new Promise<any>((resolve,reject)=>{
      const child=spawn("python",["src/box.py",role,worker],{stdio:"pipe"});
      let output="",error="";
      child.stdout.setEncoding("utf8").on("data",x=>output+=x);
      child.stderr.setEncoding("utf8").on("data",x=>error+=x);
      child.on("error",reject);
      child.stdin.on("error",reject);
      child.on("close",code=>{
        try {
          if(code!==0) throw Error("Private tool failed "+code+" "+error.slice(-1500));
          const reply=JSON.parse(output);
          if(reply.error) throw Error(reply.error);
          resolve(reply.result);
        } catch(e) {reject(e);}
      });
      child.stdin.end(JSON.stringify({name,args}));
    });
  }
  return [pi.createReadToolDefinition,pi.createWriteToolDefinition,pi.createEditToolDefinition,
    pi.createBashToolDefinition,pi.createFindToolDefinition,pi.createGrepToolDefinition,pi.createLsToolDefinition]
    .map(make=>{
      const {name,label,description,parameters}=make("/work");
      return {name,label,description,parameters,execute(_id:string,args:any){
        const result=queue.then(()=>run(name,args));
        queue=result.then(()=>{},()=>{});
        return result;
      }};
    });
}

