#!/usr/bin/env bash
set -euo pipefail
if [[ ! -f /opt/embody-runtime/env.sh ]] && command -v docker >/dev/null; then
  exec "$(dirname -- "$0")/eval_unseen_a6000.sh" "$@"
fi
exec "$(dirname -- "$0")/eval_split.sh" valid_unseen "$@"
