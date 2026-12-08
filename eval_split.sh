#!/usr/bin/env bash
# CCI image with /usr/local/bin/embody. Run from any directory.
set -euo pipefail
split=${1:-}
shift
case "$split" in
  train) phase=train; entry=eval_train.sh ;;
  valid_seen) phase=valid; entry=eval_seen.sh ;;
  valid_unseen) phase=test; entry=eval_unseen.sh ;;
  *) echo "Unsupported evaluation split: $split" >&2; exit 2 ;;
esac
usage() {
  cat <<HELP
Usage: ./$entry [--dry-run] MODE [EXPERIMENT | CHECKPOINT.json]
  full      TASK + CTA from runs/EXPERIMENT/full/harness.json
  solo      TASK only from a full checkpoint
  evolving  TASK only from runs/EXPERIMENT/evolving/harness.json
  fixed     TASK baseline without a checkpoint
A file can be harness.json or a training episode's updated.json.
All $split tasks, separate runs/${phase}_* output.
On train, full and evolving update their own harness after each episode.
Omit the checkpoint for fresh training. A supplied checkpoint seeds a new run
from task 0. fixed and solo stay frozen, as do valid_seen and valid_unseen.
HELP
}
die() { echo "$*" >&2; exit 1; }
dry=0
if [[ ${1:-} == --dry-run ]]; then dry=1; shift; fi
case ${1:-} in
  -h|--help) usage; exit 0 ;;
  fixed) [[ $# == 1 ]] || die "fixed takes no harness" ;;
  full|solo|evolving)
    if [[ $split == train && $1 != solo && $# == 1 ]]; then
      : # Start training without a seed checkpoint.
    elif [[ $# != 2 || -z ${2:-} ]]; then
      usage >&2; exit 2
    fi ;;
  *) usage >&2; exit 2 ;;
esac
mode=$1
frozen=true
if [[ $split == train && ( $mode == full || $mode == evolving ) ]]; then
  frozen=false
fi
group=$mode
if [[ $mode == solo ]]; then group=full; fi
root=$(cd -- "$(dirname -- "$0")" && pwd -P)
src=''
label=baseline
if [[ $frozen == false && $# == 1 ]]; then
  label=scratch
elif [[ $mode != fixed ]]; then
  if [[ $2 =~ ^[a-zA-Z0-9_-]+$ ]]; then
    label=$2
    src="$root/runs/$label/$group/harness.json"
  else
    src=$(realpath -e -- "$2") || die "Checkpoint not found: $2"
    label=checkpoint
  fi
  [[ -s $src && -f $src ]] || die "Missing checkpoint: $src"
fi
cd "$root"
[[ -s .env && -x /usr/local/bin/embody ]] || die "Missing .env or CCI launcher"
source /opt/embody-runtime/env.sh
umask 077
tmp=$(mktemp -d /tmp/embody-eval.XXXXXXXX)
trap 'rm -rf -- "$tmp"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
export EMBODY_PROJECT="$tmp" RUNS_PATH="$root/runs"
unset EMBODY_ATTEMPT
cp -R code prompts "$tmp/"
ln -s "$root/.secrets" "$tmp/.secrets"
name="${phase}_$(date -u +%Y%m%dT%H%M%SZ)_${mode}_${label}_$$"
out="$RUNS_PATH/$name"
count=$(python - "$mode" "$src" "$tmp" "$split" <<'PY'
import base64, json, os, random, sys
from pathlib import Path
mode, source, tmp, split = sys.argv[1:]
tmp = Path(tmp)
if source:
    raw = Path(source).read_bytes()
    h = json.loads(raw)
    for role in (['TASK','CTA'] if mode == 'full' else ['TASK']):
        if not isinstance(h, dict) or role not in h:
            raise SystemExit(f'Missing {role} in checkpoint')
        item = h[role]
        if isinstance(item, dict) and isinstance(item.get("files"), dict):
            for path, body in item["files"].items():
                if any(part in ("", ".", "..") for part in path.split("/")) or "\x00" in path:
                    raise SystemExit(f'Unsafe checkpoint path: {path!r}')
                base64.b64decode(body, validate=True)
        elif not (isinstance(item, str) or isinstance(item, dict) and
                  any(k in item for k in ("memory", "tools", "skill"))):
            raise SystemExit(f'Invalid {role} checkpoint')
    (tmp/'harness.json').write_bytes(raw)
root = Path(os.environ['ALFWORLD_DATA'])/'json_2.1.1'/split
paths = sorted(root.glob('*/*/traj_data.json'))
if not paths:
    raise SystemExit(f'No {split} tasks found')
random.Random(42).shuffle(paths)
tasks = [dict(index=i, path=str(p.relative_to(root)), game=json.loads(p.read_text())['task_id'])
         for i,p in enumerate(paths)]
if len({t['game'] for t in tasks}) != len(tasks):
    raise SystemExit('Duplicate task IDs')
(tmp/'tasks.json').write_text(json.dumps(tasks, indent=2))
print(len(tasks))
PY
)
unset EMBODY_UNSEEN_MANIFEST
grep -q EMBODY_EVAL_MANIFEST "$tmp/code/src/world.py" || die "world.py lacks full-split support"
# Keep model, sampling, budget and SwanLab settings. Never source .env as shell code.
cp .env "$tmp/base"
make_env() {
  cat "$tmp/base" > "$tmp/.env"
  printf '\nMODE=%s\nEXPERIMENT=%s\nSPLIT=%s\nFROZEN_EVAL=%s\nSTART=%s\nEPISODES=1\n' "$mode" "$name" "$split" "$frozen" "$1" >> "$tmp/.env"
}
make_env 0
if grep -Eq '^SWANLAB_MODE=online[[:space:]]*$' "$tmp/.env"; then
  [[ -s .secrets/swanlab.key ]] || die "Missing SwanLab key"
fi
echo "mode=$mode split=$split tasks=$count frozen=$frozen checkpoint=${src:-none}"
echo "output=$out"
if (( dry )); then exit 0; fi
mkdir -p "$RUNS_PATH"
mkdir "$out"
mkdir "$out/$group"
cp "$tmp/tasks.json" "$out/"
if [[ -n $src ]]; then
  cp "$tmp/harness.json" "$out/$group/harness.json"
  if [[ $frozen == false ]]; then
    cp "$tmp/harness.json" "$out/initial-harness.json"
    chmod 400 "$out/initial-harness.json"
    sha256sum "$out/initial-harness.json" > "$out/checkpoint.sha256"
  else
    chmod 400 "$out/$group/harness.json"
    sha256sum "$out/$group/harness.json" > "$out/checkpoint.sha256"
  fi
  printf '%s\n' "$src" > "$out/source.txt"
fi
export EMBODY_EVAL_MANIFEST="$out/tasks.json"
errors=0
for ((i=0; i<count; i++)); do
  make_env "$i"
  echo "[$((i+1))/$count] START $i" | tee -a "$out/status.log"
  if /usr/local/bin/embody run > "$out/episode-$i.log" 2>&1; then
    echo "END $i" >> "$out/status.log"
  else
    rc=$?
    echo "ERROR $i exit=$rc ($out/episode-$i.log)" | tee -a "$out/status.log" >&2
    # Abort on setup failures or interrupts. Isolated episode errors count as attempts.
    if (( rc >= 128 )) || ! compgen -G "$out/$group/run-$mode-$split-$i-*/attempt.json" >/dev/null; then exit "$rc"; fi
    errors=$((errors+1))
  fi
done
echo "FINISHED tasks=$count errors=$errors" | tee -a "$out/status.log"
(( errors == 0 ))
