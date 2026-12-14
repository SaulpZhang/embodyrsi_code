import type {Role} from "./agents.ts";
import type {Harness} from "./harness.ts";

export const dualModes=new Set(["full","full_task","full_cta","full_alternating"]);
export const blockSize=20;

// Use the manifest index, independent of process restarts, failures and retries.
export function learners(mode:string,split:string,frozen:boolean,index:number):Role[] {
  if(frozen || split!=="train" || mode==="fixed" || mode==="solo") return [];
  switch(mode){
    case "full": return ["TASK","CTA"];
    case "full_task": case "evolving": return ["TASK"];
    case "full_cta": return ["CTA"];
    case "full_alternating": return [Math.floor(index/blockSize)%2===0?"TASK":"CTA"];
    default: throw Error("Unknown evolution mode: "+mode);
  }
}

export function skillChanges(before:Harness,after:Harness){
  const skills=(h:Harness)=>Object.keys(h.files).filter(k=>k.startsWith("skills/") && k.endsWith("/SKILL.md"));
  const old=skills(before),now=skills(after);
  return {added:now.filter(k=>!(k in before.files)),removed:old.filter(k=>!(k in after.files)),
    revised:now.filter(k=>k in before.files && before.files[k]!==after.files[k])};
}

// Count at most one successful read per skill and learning episode. These are
// observed co-occurrences, never automatic scores or criteria for removal.
export function usageFor(h:Harness,reads:Set<string>,won:boolean){
  const paths=new Set([...reads].map(p=>p.replace(/^(?:\/work\/|\.\/)/,"")));
  const usage:NonNullable<Harness["skillUsage"]>={};
  for(const path of Object.keys(h.files)){
    if(!path.startsWith("skills/") || !path.endsWith("/SKILL.md")) continue;
    const old=h.skillUsage?.[path];
    const read=paths.has(path);
    if(old || read) usage[path]={episodes:(old?.episodes??0)+Number(read),wins:(old?.wins??0)+Number(read && won)};
  }
  return usage;
}
