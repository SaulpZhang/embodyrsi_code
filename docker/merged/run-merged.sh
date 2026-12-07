#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
mode=${1:-smoke}
case "$mode" in smoke|run) ;; *) echo "Usage: GPU=2 $0 [smoke|run]" >&2; exit 2;; esac
: "${GPU:?Set GPU to a free device index}"
[[ "$GPU" =~ ^[0-9]+$ ]] || exit 2
test -s .env && test -f code/src/main.ts && test -d prompts || { echo 'Missing project files' >&2; exit 1; }
if [[ -z ${MODEL_DIR:-} ]]; then
  hub="$HOME/.cache/huggingface/hub/models--Qwen--Qwen3.5-9B"
  MODEL_DIR="$hub/snapshots/$(cat "$hub/refs/main")"
fi
test -s "$MODEL_DIR/config.json" || { echo 'Set MODEL_DIR to the local Qwen3.5-9B directory' >&2; exit 1; }
args=(--network none)
if [[ $mode == run ]] && grep -Eq '^SWANLAB_MODE=online[[:space:]]*$' .env; then
  key=${SWAN_KEY_PATH:-$PWD/.secrets/swanlab.key}
  test -s "$key" || { echo 'Missing SwanLab key' >&2; exit 1; }
  args=(--network bridge -v "$key:/run/secrets/swanlab:ro")
fi
# Resolve both levels of Hugging Face cache symlinks without exposing unrelated models.
for f in "$MODEL_DIR"/*; do
  [[ -f "$f" ]] || continue
  args+=(-v "$(realpath "$f"):/models/Qwen3.5-9B/${f##*/}:ro")
done
out=${RUNS_PATH:-$PWD/runs}
mkdir -p "$out"
exec docker run --rm --init --pull=never --gpus "device=$GPU" --shm-size 6g \
  --security-opt=no-new-privileges --device /dev/null:/opt/boxes/TASK/dev/null:rw --device /dev/null:/opt/boxes/CTA/dev/null:rw \
  -e HOST_UID="$(id -u)" -e HOST_GID="$(id -g)" -e HF_HUB_OFFLINE=1 -e VLLM_NO_USAGE_STATS=1 \
  -v "$PWD/code/src:/app/src:ro" -v "$PWD/prompts:/app/prompts:ro" -v "$PWD/.env:/app/.env:ro" -v "$out:/app/runs" \
  "${args[@]}" embodyrsi:oracle-vllm-0.29.0 embody-stack "$mode" --enforce-eager --max-num-seqs 1 --gpu-memory-utilization 0.78
