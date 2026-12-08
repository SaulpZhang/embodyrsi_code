#!/usr/bin/env bash
set -euo pipefail
exec "$(dirname -- "$0")/eval_split.sh" valid_unseen "$@"
