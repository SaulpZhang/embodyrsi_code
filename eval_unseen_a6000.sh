#!/usr/bin/env bash
set -euo pipefail
exec "$(dirname -- "$0")/eval_a6000.sh" valid_unseen "$@"
