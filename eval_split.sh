#!/usr/bin/env bash
# CCI image with /usr/local/bin/embody. Run from any directory.
set -euo pipefail
split=${1:-}
shift
case "$split" in
  train) entry=eval_train.sh ;;
  valid_seen) entry=eval_seen.sh ;;
  valid_unseen) entry=eval_unseen.sh ;;
  *) echo "Unsupported evaluation split: $split" >&2; exit 2 ;;
esac
usage() {
  cat <<HELP
Usage: ./$entry [--dry-run] MODE [EXPERIMENT | CHECKPOINT.json] [--per-type N]
  --per-type N  Train only. Positive integer overriding TRAIN_TASKS_PER_TYPE (default 20).
  full      TASK + CTA from runs/EXPERIMENT/full/harness.json
  full_task         TASK + CTA, only TASK learns
  full_cta          TASK + CTA, only CTA learns
  full_alternating  TASK + CTA, switch learner every 20 training tasks, TASK first
  solo      TASK only from a full checkpoint
  evolving  TASK only from runs/EXPERIMENT/evolving/harness.json
  fixed     TASK baseline without a checkpoint
A file can be harness.json or a training episode's updated.json.
Train uses up to N trials per type. Evaluation uses the full split.
Train automatically runs frozen valid_unseen in the same experiment after the last task.
Training modes update the active roles after each episode.
Omit the checkpoint for fresh training. A supplied checkpoint seeds a new run
from task 0. fixed and solo stay frozen, as do valid_seen and valid_unseen.
HELP
}
die() { echo "$*" >&2; exit 1; }
dry=0
per_type=''
positional=()
while (( $# )); do
  case "$1" in
    --dry-run) dry=1 ;;
    --per-type)
      [[ $split == train ]] || die "--per-type is only valid for train"
      [[ -z $per_type && $# -ge 2 && $2 =~ ^[1-9][0-9]*$ ]] || die "Specify --per-type once with a positive integer"
      per_type=$2
      shift ;;
    *) positional+=("$1") ;;
  esac
  shift
done
set -- "${positional[@]}"
case ${1:-} in
  -h|--help) usage; exit 0 ;;
  fixed) [[ $# == 1 ]] || die "fixed takes no harness" ;;
  full|full_task|full_cta|full_alternating|solo|evolving)
    if [[ $split == train && $1 != solo && $# == 1 ]]; then
      : # Start training without a seed checkpoint.
    elif [[ $# != 2 || -z ${2:-} ]]; then
      usage >&2; exit 2
    fi ;;
  *) usage >&2; exit 2 ;;
esac
mode=$1
frozen=true
if [[ $split == train && $mode != fixed && $mode != solo ]]; then
  frozen=false
fi
group=$mode
if [[ $mode == solo ]]; then group=full; fi
root=$(cd -- "$(dirname -- "$0")" && pwd -P)
src=''
if [[ $mode != fixed && $# == 2 ]]; then
  if [[ $2 =~ ^[a-zA-Z0-9_-]+$ ]]; then
    src="$root/runs/$2/$group/harness.json"
    # A dual-agent checkpoint can seed any dual mode or a solo evaluation.
    if [[ ! -f $src && ( $mode == full* || $mode == solo ) ]]; then
      for other in full full_task full_cta full_alternating; do
        candidate="$root/runs/$2/$other/harness.json"
        if [[ -f $candidate ]]; then src=$candidate; break; fi
      done
    fi
  else
    src=$(realpath -e -- "$2") || die "Checkpoint not found: $2"
  fi
  [[ -s $src && -f $src ]] || die "Missing checkpoint: $src"
fi
cd "$root"
[[ -s .env ]] || die "Missing .env"
if [[ -f /opt/embody-runtime/env.sh ]]; then
  source /opt/embody-runtime/env.sh
  unset EMBODY_DOCKER_OWNER
elif [[ ( $split != train && $split != valid_unseen ) || ! ${EMBODY_DOCKER_OWNER:-} =~ ^[0-9]+:[0-9]+$ ]]; then
  die "Missing CCI launcher or Docker evaluation environment"
fi
umask 077
tmp=$(mktemp -d /tmp/embody-eval.XXXXXXXX)
trap 'rm -rf -- "$tmp"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
export EMBODY_PROJECT="$tmp" RUNS_PATH="$root/runs"
unset EMBODY_ATTEMPT
cp -R code prompts "$tmp/"
cp run_cci.py "$tmp/"
ln -s "$root/.secrets" "$tmp/.secrets"
cp .env "$tmp/.env"
if [[ $split == train ]]; then
  if [[ -z $per_type ]]; then
    per_type=$(node -e 'const env = require("node:util").parseEnv(require("node:fs").readFileSync(process.argv[1], "utf8")); process.stdout.write(env.TRAIN_TASKS_PER_TYPE ?? "20")' "$tmp/.env")
  fi
  [[ $per_type =~ ^[1-9][0-9]*$ ]] || die "TRAIN_TASKS_PER_TYPE must be a positive integer"
  printf '\nTRAIN_TASKS_PER_TYPE=%s\n' "$per_type" >> "$tmp/.env"
fi
count=$(python -B - "$mode" "$src" "$tmp" "$split" "$per_type" <<'PY'
import base64, json, os, random, sys
from pathlib import Path
mode, source, tmp, split, per_type = sys.argv[1:]
tmp = Path(tmp)
if source:
    raw = Path(source).read_bytes()
    h = json.loads(raw)
    for role in (['TASK','CTA'] if mode in ('full','full_task','full_cta','full_alternating') else ['TASK']):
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
def manifest(split, folder):
    root = Path(os.environ['ALFWORLD_DATA'])/'json_2.1.1'/split
    paths = sorted(root.glob('*/*/traj_data.json'))
    if not paths:
        raise SystemExit(f'No {split} tasks found')
    if split == 'train':
        sys.path.insert(0, str(tmp/'code/src'))
        from train_sampling import sample_train
        paths = sample_train(paths, int(per_type))
    else:
        random.Random(42).shuffle(paths)
    tasks = [dict(index=i, path=str(p.relative_to(root)), game=json.loads(p.read_text())['task_id'])
             for i,p in enumerate(paths)]
    if len({t['game'] for t in tasks}) != len(tasks):
        raise SystemExit('Duplicate task IDs')
    (folder/'tasks.json').write_text(json.dumps(tasks, indent=2))
    return len(tasks)

count = manifest(split, tmp)
if split == 'train':
    unseen = tmp/'valid_unseen'
    unseen.mkdir()
    count = f'{count} per_type={per_type} seed=42 valid_unseen_tasks={manifest("valid_unseen", unseen)}'
print(count)
PY
)
unset EMBODY_UNSEEN_MANIFEST
grep -q EMBODY_EVAL_MANIFEST "$tmp/code/src/world.py" || die "world.py lacks full-split support"
if grep -Eq '^SWANLAB_MODE=online[[:space:]]*$' "$tmp/.env"; then
  [[ -s .secrets/swanlab.key ]] || die "Missing SwanLab key"
fi
name_args=("$mode" "$split")
if (( dry )); then name_args+=(--dry-run); fi
name=$(python -B "$tmp/code/src/run_name.py" "${name_args[@]}")
out="$RUNS_PATH/$name"
echo "mode=$mode split=$split tasks=$count frozen=$frozen checkpoint=${src:-none}"
echo "output=$out"
if (( dry )); then exit 0; fi
if [[ -n ${EMBODY_DOCKER_OWNER:-} ]]; then
  # Only hand back the directory atomically reserved for this invocation.
  python -B docker/run_access.py "$out" "${EMBODY_DOCKER_OWNER%:*}" &
  access_pid=$!
  finish_docker() {
    kill "$access_pid" 2>/dev/null || true
    wait "$access_pid" 2>/dev/null || true
    chown -hR -- "$EMBODY_DOCKER_OWNER" "$out"
    rm -rf -- "$tmp"
  }
  trap finish_docker EXIT
fi
mkdir "$out/$group"
cp "$tmp/tasks.json" "$out/"
if [[ $split == train ]]; then
  cp -R "$tmp/valid_unseen" "$out/"
fi
if [[ -n $src ]]; then
  cp "$tmp/harness.json" "$out/$group/harness.json"
  if [[ $frozen == false ]]; then
    cp "$tmp/harness.json" "$out/initial-harness.json"
    chmod 400 "$out/initial-harness.json"
    (cd "$out" && sha256sum initial-harness.json > checkpoint.sha256)
  else
    chmod 400 "$out/$group/harness.json"
    (cd "$out" && sha256sum "$group/harness.json" > checkpoint.sha256)
  fi
  printf '%s\n' "$src" > "$out/source.txt"
fi
python -B "$tmp/run_cci.py" start "$name" "$mode" "$split" "$frozen" "$tmp"
