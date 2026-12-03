#!/bin/bash
set -eu
cd "$(dirname "$0")/assets"
fetch() {
  if ! test -f "$1"; then
    curl -fLsS --retry 4 -C - -o "$1.part" "$2"
    echo "$3  $1.part" | sha256sum -c -
    mv "$1.part" "$1"
  fi
  echo "$3  $1" | sha256sum -c -
}
fetch scenes.zip https://github.com/alfworld/alfworld/releases/download/0.2.2/json_2.1.1_json.zip 25171f16e20ad7b048c47275c45b0babf3aa1cbab29cec97387922350a9844bc &
pid=$!
fetch unity.zip https://ai2-thor.s3.us-west-2.amazonaws.com/builds/thor-201909061227-Linux64.zip cc61de810ddb8d681e9f6a7e342dd2d2c8454db413dd681de6bc85d2b2f70459
wait "$pid"
