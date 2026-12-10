#!/usr/bin/env bash
# Host entry point. The Oracle image supplies the runtime, never the model server.
set -euo pipefail
root=$(cd -- "$(dirname -- "$0")" && pwd -P)
[[ -s $root/.env ]] || { echo "Missing $root/.env" >&2; exit 1; }
split=${1:-}
case "$split" in
  train|valid_unseen) shift ;;
  *) echo "Expected train or valid_unseen" >&2; exit 2 ;;
esac
mkdir -p "$root/runs"
mounts=()
for item in docker/run_access.py code prompts run_cci.py eval_split.sh .env .secrets/swanlab.key; do
  [[ -e $root/$item ]] || continue
  mounts+=(-v "$root/$item:$root/$item:ro")
done
# Keep checkpoint paths relative to the caller. Mount only the supplied file
# for seeds outside runs/, without exposing the caller's working directory.
args=("$@")
for i in "${!args[@]}"; do
  file=${args[i]}
  if [[ $file == */* || $file == *.json ]]; then
    file=$(realpath -e -- "$file") || { echo "Checkpoint not found: ${args[i]}" >&2; exit 1; }
    [[ -f $file ]] || { echo "Expected a checkpoint file: $file" >&2; exit 1; }
    if [[ $file != "$root/runs/"* ]]; then
      mounts+=(-v "$file:/input/checkpoint.json:ro")
      file=/input/checkpoint.json
    fi
    args[i]=$file
  fi
done
exec docker run --rm --init --pull=never --network host --security-opt=no-new-privileges \
  -e EMBODY_DOCKER_OWNER="$(id -u):$(id -g)" \
  "${mounts[@]}" -v "$root/runs:$root/runs:rw" -w "$root" \
  --entrypoint bash embodyrsi:oracle ./eval_split.sh "$split" "${args[@]}"
