#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
d=$(mktemp -d)
trap 'rm -rf -- "$d"' EXIT
echo "test workspace $d"
cp -R code prompts eval*.sh resume.sh run_cci.py "$d/"
cd "$d"
cat > .env <<'EOF'
TASK_MODEL=mock
CTA_MODEL=mock
TASK_BASE_URL=http://localhost:8000/v1
CTA_BASE_URL=http://localhost:8000/v1
TASK_API_KEY=dummy-not-for-snapshot
MAX_STEPS=50
MAX_CALLS=unlimited
SWANLAB_MODE=disabled
EOF
sed -i 's/paths = sorted(root.glob(.*$/&[:3]/' eval_split.sh
sed -i 's/config, mind, type Role/config, type Role/;1i import {mind} from "./mock.ts";
s/await plan(flow,view())/"plan"/' code/src/main.ts
cat > code/src/mock.ts <<'EOF'
import {materialize,box,nativeTools} from "./native.ts";
import assert from "node:assert/strict";
export async function mind(role,cfg,h,dir,history,learn) {
  console.log("slot",process.env.EMBODY_UID_BASE,process.env.DISPLAY);
  if(learn && cfg.start) assert.equal(Buffer.from(h.files["memory.md"],"base64").toString(),role+(cfg.start-1));
  if(cfg.split==="valid_unseen") {
    assert(!learn && cfg.frozenEval);
    assert.equal(Buffer.from(h.files["memory.md"],"base64").toString(),role+"2");
    if(cfg.start===1 && process.env.INJECT_TEST) throw Error("Simulate interrupted evaluation");
  }
  materialize(box(role),h,role);
  const tools=nativeTools(role);
  async function write(){
    const result=await tools.find(t=>t.name==="write").execute("test",{path:"memory.md",content:role+cfg.start},undefined,undefined,{});
    assert(!result.isError);
  }
  return {ask:async()=>{assert(learn);await write()},dispose:async()=>{}};
}
EOF
cat > code/src/world.py <<'EOF'
import json,os,sys,time
index=int(sys.argv[2])
game=json.load(open(os.environ["EMBODY_EVAL_MANIFEST"]))[index]["game"]
time.sleep(1)
print(json.dumps(dict(game=game,won=True,commands=[],frame="0000.png")),flush=True)
EOF
# Crash in the window between replacing the rolling checkpoint and committing index 1.
sed -i '/renameSync(dir+"\/checkpoint.tmp",checkpoint);/a\      if(index===1 \&\& process.env.INJECT) process.kill(process.pid,"SIGKILL");' code/src/main.ts
INJECT=1 ./eval_train.sh full > full.log 2>&1 & one=$!
./eval_train.sh evolving > evolving.log 2>&1 & two=$!
wait "$one" && exit 2
wait "$two"
cmp runs/train_full_*/tasks.json runs/train_evolving_*/tasks.json
dir=$(echo runs/train_full_*)
[[ "$dir" =~ ^runs/train_full_[0-9]{8}T[0-9]{6}Z$ ]]
test -f "$dir/full/harness.json"
test "$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["next"])' "$dir/state.json")" = 1
! grep -r -q dummy-not-for-snapshot "$dir/runner" "$dir/config.json"
echo 'broken' > "$dir/full/harness.json"
echo 'changed' > code/src/main.ts
sed -i 's/MAX_STEPS=50/MAX_STEPS=1/' .env
echo 'TRAIN_TASKS_PER_TYPE=1' >> .env
echo 'CTA_REVIEW_MODE=always' >> .env
./resume.sh "${dir#runs/}" --dry-run
test -d "$dir"
if INJECT=1 ./resume.sh "${dir#runs/}" > retry-first.log 2>&1; then exit 4; fi
original="$dir"
dir="${original}_retry_1"
test -f "$dir/episode-1_retry_1.log"
INJECT_TEST=1 ./resume.sh "${dir#runs/}" > retry.log 2>&1 & retry=$!
dir="${original}_retry_2"
for _ in {1..100}; do
  [[ -d $dir ]] && break
  sleep 0.05
done
test -d "$dir"
if ./resume.sh "${dir#runs/}" --dry-run > dup.log 2>&1; then exit 3; fi
grep 'already has' dup.log
if wait "$retry"; then exit 5; fi
grep -q "Simulate interrupted evaluation" "$dir/valid_unseen/episode-1.log"
test "$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["next"])' "$dir/valid_unseen/state.json")" = 1
before=$(sha256sum "$dir/full/harness.json" | cut -d" " -f1)
./resume.sh "${dir#runs/}"
dir="${original}_retry_3"
test "$before" = "$(sha256sum "$dir/full/harness.json" | cut -d" " -f1)"
test -f "$dir/valid_unseen/episode-1_retry_1.log"
test "$(find "$dir/full" -name 'run-full-valid_unseen-*' | wc -l)" = 4
test "$(find "$dir/full" -path '*valid_unseen*/updated.json' | wc -l)" = 0
grep -q 'FINISHED tasks=3 valid_unseen=3' "$dir/status.log"
test -f "$dir/episode-1_retry_2.log"
test "$(find "$dir/full" -path "*/run-full-train-*/attempt.json"|wc -l)" = 5
test "$(find "$dir" -maxdepth 1 -name 'episode-1*.log'|wc -l)" = 3
grep -q '"reviewMode":"adaptive"' "$dir"/full/run-full-train-2-*/events.jsonl
grep '"maxSteps":50' "$dir"/full/run-full-train-2-*/events.jsonl
./resume.sh "${dir#runs/}" --dry-run
grep 'slot' runs/*/episode-0.log
cat "$dir/status.log"
echo PASS
