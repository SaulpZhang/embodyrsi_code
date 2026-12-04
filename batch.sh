#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
name=${1:?experiment name required}
[[ "$name" =~ ^[a-zA-Z0-9_-]+$ ]]
base="$PWD/runs/$name"
mkdir -p runs
mkdir "$base"
mkdir "$base/runner"
cp -r code prompts run.sh "$base/runner/"
export SWAN_KEY_PATH="$PWD/.secrets/swanlab.key"
export RUNS_PATH="$PWD/runs"
umask 077
sed -e "s/^EXPERIMENT=.*/EXPERIMENT=$name/" -e 's/^MODE=.*/MODE=full/;s/^SPLIT=.*/SPLIT=train/;s/^START=.*/START=0/;s/^EPISODES=.*/EPISODES=1/;s/^MAX_STEPS=.*/MAX_STEPS=50/;s/^MAX_CALLS=.*/MAX_CALLS=unlimited/' .env > "$base/runner/.env.base"
cd "$base/runner"
docker image inspect --format '{{.Id}}' embodyrsi:oracle > ../image.txt
sed -i "s/^image=.*/image=$(cat ../image.txt)/" run.sh
failures=0
for i in {0..39}; do
  sed "s/^START=.*/START=$i/" .env.base > .env
  export EMBODY_ATTEMPT="$(cat /proc/sys/kernel/random/uuid)"
  attempt="../full/run-full-train-$i-$EMBODY_ATTEMPT"
  mkdir -p "$attempt"
  printf '{"index":%s,"mode":"full","split":"train"}\n' "$i" > "$attempt/attempt.json"
  echo "$(date -Is) START $i" >> ../status.log
  if ./run.sh run > "../episode-$i.log" 2>&1; then
    echo "$(date -Is) END $i" >> ../status.log
    failures=0
  else
    rc=$?
    echo "$(date -Is) ERROR $i exit=$rc" >> ../status.log
    # Reconcile even if Docker exited before the controller could publish.
    if grep -qx "SWANLAB_MODE=online" .env; then
      project=$(sed -n 's/^SWANLAB_PROJECT=//p' .env)
      ./run.sh metrics-sync "$name" full "$project" >> "../episode-$i.log" 2>&1 || echo "Pending metrics sync for $i" >&2
    elif grep -qx "SWANLAB_MODE=local" .env; then
      ./run.sh metrics "$name" full >> "../episode-$i.log" 2>&1 || echo "Pending metrics rebuild for $i" >&2
    fi
    failures=$((failures+1))
    if ((failures>=3)); then exit 1; fi
  fi
done
echo "$(date -Is) FINISHED" >> ../status.log

