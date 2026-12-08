import assert from "node:assert/strict";
import {normalizeSkillNames} from "./skill-names.ts";
const doc=(name:string)=>Buffer.from("---\nname: "+name+"\ndescription: test\n---\nBody").toString("base64");
const f=(dir:string,name:string)=>({["skills/"+dir+"/SKILL.md"]:doc(name)});
const h={files:{...f("old",'"new-name"'),"skills/old/bin/run":"AAEC","AGENTS.md":"YQ=="}};
assert.deepEqual(normalizeSkillNames(h),[{from:"skills/old",to:"skills/new-name"}]);
assert.deepEqual(h.files,{...f("new-name",'"new-name"'),"skills/new-name/bin/run":"AAEC","AGENTS.md":"YQ=="});
assert.deepEqual(normalizeSkillNames(h),[]);
for(const files of [
  {...f("a","b"),...f("b","b")},
  {...f("a","c"),...f("b","c")},
  {...f("a","b"),"skills/b/data":"AA=="},
  f("a","../escape"),f("a","bad--name"),f("a","[broken"),f("a","x".repeat(65))
]){
  const before=structuredClone(files);
  const events=normalizeSkillNames({files});
  assert(events.length && events.every(e=>e.reason));
  assert.deepEqual(files,before);
}
console.log("PASS skill directory normalization, idempotence, conflicts and invalid names");
