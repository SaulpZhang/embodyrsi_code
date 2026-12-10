#!/usr/bin/env bash
# No network, real coordinator and commits, scripted model and world.
set -euo pipefail
cd "$(dirname "$0")/.."
d=$(mktemp -d)
trap 'rm -rf -- "$d"' EXIT
cp -R code prompts eval*.sh run_cci.py "$d/"
cd "$d"
cat > .env <<'ENV'
TASK_MODEL=mock
CTA_MODEL=mock
TASK_BASE_URL=http://localhost:8000/v1
CTA_BASE_URL=http://localhost:8000/v1
MAX_STEPS=50
MAX_CALLS=unlimited
SWANLAB_MODE=disabled
ENV
sed -i 's/paths = sorted(root.glob(.*$/\0[:3]/' eval_split.sh
sed -i 's/config, mind, type Role/config, type Role/;1i import {mind} from "./mock.ts";' code/src/main.ts
cat > code/src/mock.ts <<'TS'
import {DecisionError} from "./protocol.ts";
import {materialize,box} from "./native.ts";
import {mkdirSync,writeFileSync} from "node:fs";
import assert from "node:assert/strict";
export async function mind(role,cfg,h,dir) {
  mkdirSync(dir+"/"+role,{recursive:true});
  materialize(box(role),h,role);
  if(cfg.split==="train" && cfg.start===2) {
    assert.equal(h.files["memory.md"],role==="TASK"?undefined:Buffer.from("CTA0").toString("base64"));
  }
  return {dispose(){},async ask(phase,input,frame,left,submit) {
    if(cfg.split==="train" && cfg.start===1 && phase==="plan")
      throw new DecisionError("simulated task truncation");
    if(phase==="reflect") {
      writeFileSync(box(role)+"/memory.md",role+cfg.start);
      if(role==="TASK" && cfg.start===0) throw new DecisionError("simulated reflection failure");
    }
    if(submit) await submit({command:"plan",reason:"fixture",callId:"plan"});
    return "PASS";
  }};
}
TS
cat > code/src/world.py <<'PY'
import json,os,sys
from pathlib import Path
idx=int(sys.argv[2])
game=json.loads(Path(os.environ["EMBODY_EVAL_MANIFEST"]).read_text())[idx]["game"]
(Path(sys.argv[3])/"0000.png").touch()
print(json.dumps(dict(game=game,won=not (sys.argv[1]=="train" and idx==1),
                      commands=[],frame="0000.png",instruction="fixture")),flush=True)
PY
./eval_train.sh full || { tail -n 24 runs/*/episode-*.log; exit 1; }
dir=$(echo runs/train_full_*)
grep -q reflection_rollback "$dir"/full/run-full-train-0-*/events.jsonl
grep -q 'FAILED 1 Agent decision failed' "$dir/status.log"
cmp "$dir"/full/run-full-train-0-*/updated.json "$dir"/full/run-full-train-1-*/updated.json
test "$(find "$dir/full" -name failure.json | wc -l)" = 1
grep -q 'FINISHED tasks=3 valid_unseen=3' "$dir/status.log"
echo 'PASS reflection rollback, failed task retry, preserved harness and subsequent evaluation'
