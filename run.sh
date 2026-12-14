#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
image=embodyrsi:oracle
archive=docker/embodyrsi-oracle.tar
case "${1:-run}" in
 build) bash docker/fetch.sh; docker build --network host -t embodyrsi:swan docker && docker build --network host -t "$image" - < docker/Dockerfile.oracle ;;
 save) docker save -o "$archive.tmp" "$image"; mv "$archive.tmp" "$archive"; sha256sum "$archive" > "$archive.sha256"; exit ;;
 load) sha256sum -c "$archive.sha256"; exec docker load -i "$archive" ;;
 test) exec docker run --rm --security-opt=no-new-privileges --device /dev/null:/opt/boxes/TASK/dev/null:rw --device /dev/null:/opt/boxes/CTA/dev/null:rw --network none --pull=never --entrypoint node -v "$PWD/code/src:/app/src:ro" -v "$PWD/prompts:/app/prompts:ro" "$image" --experimental-strip-types src/test.ts ;;
 check) exec docker run --rm --security-opt=no-new-privileges --device /dev/null:/opt/boxes/TASK/dev/null:rw --device /dev/null:/opt/boxes/CTA/dev/null:rw --pull=never --network none --entrypoint tsc -v "$PWD/code/src:/app/src:ro" "$image" -p src ;;
 metrics-test) exec docker run --rm --network none --entrypoint /opt/swan/bin/python -v "$PWD/code/src:/app/src:ro" "$image" src/metrics_test.py ;;
 metrics|metrics-sync|dashboard)
    name=${2:?Specify experiment name}
    mode=${3:-full}
    [[ "$name" =~ ^[a-zA-Z0-9_-]+$ && "$mode" =~ ^(full|full_task|full_cta|full_alternating|fixed|solo|evolving)$ ]]
    base="${RUNS_PATH:-$PWD/runs}/$name"
    test -d "$base"
    if [[ "$1" == metrics-sync ]]; then
      key=${SWAN_KEY_PATH:-$PWD/.secrets/swanlab.key}
      test -s "$key"
      exec docker run --rm --user "$(id -u):$(id -g)" --entrypoint /opt/swan/bin/python -v "$key:/run/secrets/swanlab:ro" -v "$PWD/code/src:/app/src:ro" -v "$base:/app/runs/$name" "$image" src/metrics.py "runs/$name" "$mode" "${4:-embodyrsi}" online
    fi
    if [[ "$1" == metrics ]]; then
      exec docker run --rm --network none --user "$(id -u):$(id -g)" --entrypoint /opt/swan/bin/python -v "$PWD/code/src:/app/src:ro" -v "$base:/app/runs/$name" "$image" src/metrics.py "runs/$name" "$mode" "${4:-embodyrsi}"
    fi
    test -d "$base/metrics/$mode/current/swanlog"
    exec docker run --rm --user "$(id -u):$(id -g)" -p 127.0.0.1:5092:5092 -v "$base/metrics/$mode:/metrics" --entrypoint /opt/swan/bin/swanlab "$image" watch /metrics/current/swanlog --host 0.0.0.0 --port 5092 ;;
 run|smoke|offline) ;;
 *) echo "Usage: ./run.sh build|save|load|check|test|metrics-test|metrics|metrics-sync|dashboard|offline|smoke|run"; exit 2 ;;
esac
test -f .env || { echo 'Missing ~/embodyrsi/.env' >&2; exit 1; }
mkdir -p runs
secret=()
if [[ ${1:-run} == run ]] && grep -Eq '^SWANLAB_MODE=online[[:space:]]*$' .env; then
  key=${SWAN_KEY_PATH:-$PWD/.secrets/swanlab.key}
  test -s "$key" || { echo "Missing SwanLab key file" >&2; exit 1; }
  secret=(-v "$key:/run/secrets/swanlab:ro")
fi
net=host
if [[ ${1:-run} == offline ]]; then net=none; fi
exec docker run --rm --security-opt=no-new-privileges --device /dev/null:/opt/boxes/TASK/dev/null:rw --device /dev/null:/opt/boxes/CTA/dev/null:rw --pull=never --init -e EMBODY_ATTEMPT "${secret[@]}" --network "$net" -e HOST_UID="$(id -u)" -e HOST_GID="$(id -g)" \
 -v "$PWD/code/src:/app/src:ro" -v "$PWD/prompts:/app/prompts:ro" -v "$PWD/.env:/app/.env:ro" -v "${RUNS_PATH:-$PWD/runs}:/app/runs" \
 "$image" node --experimental-strip-types src/main.ts "${1:-run}"
