#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
source /opt/embody-runtime/env.sh
exec python -B run_cci.py resume "$@"
