#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
d=$(mktemp -d)
trap 'rm -rf -- "$d"' EXIT
mkdir "$d/run"
printf 'outside' > "$d/outside"
docker run --rm --network none --init --pull=never --security-opt=no-new-privileges \
  -v "$PWD/docker/run_access.py:/watch.py:ro" -v "$d:/fixture" -w /fixture \
  -e OWNER="$(id -u)" --entrypoint bash embodyrsi:oracle -ec '
  umask 077
  chown root:root outside
  chmod 600 outside
  mkdir run/old
  echo old > run/old/log
  ln -s /fixture/outside run/link
  python -B /watch.py run "$OWNER" &
  pid=$!
  sleep .5
  mkdir -p run/new/CTA
  echo new > run/new/CTA/trajectory.tmp
  chmod 600 run/new/CTA/trajectory.tmp
  mv run/new/CTA/trajectory.{tmp,json}
  mkdir -p run/many/{1..1100}
  sleep 1
  kill -0 "$pid"
  test "$(ls /proc/$pid/fd | wc -l)" -lt 32
  kill "$pid"
  chown -R "$OWNER" run/many
  '
test "$(cat "$d/run/old/log")" = old
test "$(cat "$d/run/new/CTA/trajectory.json")" = new
test ! -w "$d/run/new/CTA/trajectory.json"
test ! -r "$d/outside"
docker run --rm --network none --pull=never -v "$d:/fixture" --entrypoint chown embodyrsi:oracle -hR "$(id -u):$(id -g)" /fixture
echo PASS
