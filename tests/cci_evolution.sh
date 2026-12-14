#!/usr/bin/env bash
# Real coordinator, action protocol and checkpoints. No model, Unity or SwanLab.
set -euo pipefail
cd "$(dirname "$0")/.."
d=$(mktemp -d)
trap 'rm -rf -- "$d"' EXIT
cp -R code prompts eval*.sh run_cci.py resume.sh "$d/"
cd "$d"
cat > .env <<'ENV'
TASK_MODEL=mock
CTA_MODEL=mock
TASK_BASE_URL=http://localhost:8000/v1
CTA_BASE_URL=http://localhost:8000/v1
MAX_STEPS=2
MAX_CALLS=unlimited
SWANLAB_MODE=disabled
ENV
sed -i 's/paths = sorted(root.glob(.*$/&[:1]/' eval_split.sh
sed -i 's/config, mind, type Role/config, type Role/;1i import {mind} from "./mock.ts";' code/src/main.ts
cat > code/src/mock.ts <<'TS'
import {materialize,box} from "./native.ts";
import {mkdirSync,writeFileSync} from "node:fs";
import assert from "node:assert/strict";
export async function mind(role,cfg,h,dir,history,learn) {
  const active=cfg.mode==="full_cta"?"CTA":"TASK";
  assert.equal(learn,cfg.split==="train" && active===role);
  if(cfg.split==="valid_unseen"){
    assert(cfg.frozenEval);
    assert.equal(!!h.files["memory.md"],role===active);
  }
  mkdirSync(dir+"/"+role,{recursive:true});
  materialize(box(role),h,role);
  // A frozen peer may use temporary files. They must never enter the checkpoint.
  writeFileSync(box(role)+"/scratch.txt","temporary");
  return {dispose(){},async ask(phase,input,frame,left,submit) {
    if(phase==="reflect"){
      assert(learn);
      if(role==="CTA"){
        const [row]=input.interventions;
        assert.equal(row.original,"look");
        assert.equal(row.changed,true);
        assert.equal(row.executed,"take soap");
        assert.deepEqual(row.progress,[0,1,1]);
      }
      writeFileSync(box(role)+"/memory.md",role);
      return "saved";
    }
    if(role==="CTA") {
      if(phase==="plan")return '{"decision":"PASS"}';
      assert.equal(phase,"review");
      assert.equal(input.pending_proposal.executed,false);
      assert.deepEqual(input.executed_history,[]);
      return JSON.stringify({decision:"SUGGEST",problem:"redundant",evidence:"soap visible",suggestion:"take soap"});
    }
    const result=await submit({command:{plan:"find",propose:"look",decide:"take soap"}[phase],reason:"fixture",callId:phase});
    if(phase==="propose"){
      assert.equal(result.data.executed,false);
      assert.equal(result.data.advice.evidence,"soap visible");
    }
    return "ok";
  }};
}
TS
cat > code/src/world.py <<'PY'
import sys,json,os
from pathlib import Path
game=json.loads(Path(os.environ['EMBODY_EVAL_MANIFEST']).read_text())[0]['game']
for i in range(2):
    frame=f"{i:04d}.png"
    (Path(sys.argv[3])/frame).touch()
    print(json.dumps(dict(game=game,frame=frame,instruction="pick up soap",commands=["look","take soap"],
        held=[],feedback="ok",success=True,goal_conditions_met=i,goal_conditions_total=1,won=bool(i))),flush=True)
    if not i: assert json.loads(input())=="take soap"
PY
for mode in full_task full_cta full_alternating; do
  ./eval_train.sh "$mode" || { tail -n 25 runs/*/episode-*.log; exit 1; }
  run=$(echo runs/train_"$mode"_*)
  ./resume.sh "${run#runs/}" --dry-run
  ./eval_seen.sh --dry-run "$mode" "${run#runs/}" | grep 'frozen=true'
  python - "$run" "$mode" <<'PY'
from pathlib import Path
import sys,json
root=Path(sys.argv[1])
mode=sys.argv[2]
group=root/mode
h=json.loads((group/'harness.json').read_bytes())
active='CTA' if mode=='full_cta' else 'TASK'
other='TASK' if active=='CTA' else 'CTA'
assert 'memory.md' in h[active]['files'] and not h[other]['files']
assert len(list(group.glob('run-*/updated.json')))==1
assert json.loads((root/'valid_unseen/state.json').read_bytes())['next']==1
files=list(group.glob('run-*/interventions.json'))
assert len(files)==2
for p in files:
    row,=json.loads(p.read_bytes())
    assert row['action_changed'] and row['episode_won'] and row['review']['decision']=='SUGGEST'
PY
done
echo 'PASS dual modes, transient peer writes, intervention reflection and frozen evaluation'
