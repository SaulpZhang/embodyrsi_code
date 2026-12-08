import { parseFrontmatter } from "@mariozechner/pi-coding-agent";
import type { Harness } from "./native.ts";

type Change = {from:string; to?:string; reason?:string};

// Only operate on a training snapshot. Never touch the live box or a seed file.
export function normalizeSkillNames({files}:Harness):Change[] {
  const changes:Change[]=[];
  const pending=new Map<string,string[]>();
  const roots=new Set<string>();
  for(const path of Object.keys(files).sort()){
    const match=/^skills\/([^/]+)/.exec(path);
    if(!match) continue;
    const from="skills/"+match[1];
    roots.add(from);
    if(path!==from+"/SKILL.md") continue;
    let name:unknown;
    try {
      name=parseFrontmatter(Buffer.from(files[path],"base64").toString("utf8")).frontmatter.name;
    } catch {
      changes.push({from,reason:"invalid_yaml"});
      continue;
    }
    if(typeof name!=="string" || name.length>64 || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)){
      changes.push({from,reason:"invalid_or_missing_name"});
      continue;
    }
    const to="skills/"+name;
    if(to===from) continue;
    const sources=pending.get(to)??[];
    sources.push(from);
    pending.set(to,sources);
  }
  for(const [to,sources] of pending){
    for(const from of sources){
      if(roots.has(to) || sources.length>1){
        changes.push({from,to,reason:"name_conflict"});
        continue;
      }
      // Include scripts and resources. Leave all file bytes untouched.
      for(const path of Object.keys(files)){
        if(!path.startsWith(from+"/")) continue;
        files[to+path.slice(from.length)]=files[path];
        delete files[path];
      }
      changes.push({from,to});
    }
  }
  return changes;
}
