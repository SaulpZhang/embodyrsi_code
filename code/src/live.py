"""CCI SwanLab relay. Tail only the log files explicitly opened by this runner."""
import json
import os
from pathlib import Path
import re
import sys
import time

from cloud import sync


def redactor(key_path, env_path):
    # SDK and model credentials must never appear in mirrored error messages.
    secrets = {key_path.read_text().strip()}
    for line in env_path.read_text().splitlines():
        name, sep, value = line.partition("=")
        if sep and re.search(r"KEY|TOKEN|SECRET|PASSWORD", name, re.I):
            secrets.add(value.strip().strip("'\""))
    secrets = sorted((v for v in secrets if len(v) >= 4), key=len, reverse=True)

    def clean(line):
        for secret in secrets:
            line = line.replace(secret, "[REDACTED]")
        return re.sub(r"(?i)(bearer\s+|(?:api[_-]?key|password|token|secret)[\"']?\s*[:=]\s*[\"']?)[^\s,\"']+",
                      r"\1[REDACTED]", line)
    return clean


def follow(control, root, clean, parent, emit=print):
    """One SDK session per metric commit. Never read an active attempt as a metric."""
    current = None
    partial = b""

    def drain(final=False):
        nonlocal partial
        if current is None:
            return
        while chunk := current.read(65536):
            *lines, partial = (partial + chunk).split(b"\n")
            for line in lines:
                emit(clean(line.decode("utf8", "replace")), flush=True)
            if len(partial) > 65536:
                partial = partial[:4096] + b"...[truncated]"
        if final and partial:
            emit(clean(partial.decode("utf8", "replace")), flush=True)
            partial = b""

    try:
        while True:
            drain()
            offset = control.tell()
            raw = control.readline()
            if not raw.endswith(b"\n"):
                if os.getppid() != parent:
                    drain(True)
                    return False
                control.seek(offset)
                time.sleep(0.2)
                continue
            kind, value = json.loads(raw)
            if kind == "file":
                current = (root/value).open("rb")
            elif kind == "note":
                drain(True)
                emit(clean(value), flush=True)
            elif kind in ("commit", "stop"):
                drain(True)
                return kind == "commit"
    finally:
        if current is not None:
            current.close()


def relay(root, mode, project, control_path, parent):
    clean = redactor(Path(os.environ["EMBODY_SWAN_KEY"]), Path(".env"))
    os.chdir("/tmp")  # Do not let the SDK parse the project's .env.
    with control_path.open("rb") as control:
        more = True

        def stream():
            nonlocal more
            print("Experiment directory:", root.name, flush=True)
            more = follow(control, root, clean, parent)
            # Read the atomic local dashboard snapshot, never a partial events.jsonl
            # of the next task when the network falls behind the simulator.
            snapshot = root/"metrics"/mode/"current"/"episodes.jsonl"
            try:
                return [json.loads(line) for line in snapshot.read_text().splitlines()]
            except FileNotFoundError:
                return []

        while more:
            sync(root, mode, project, live=stream)


if __name__ == "__main__":
    relay(Path(sys.argv[1]), sys.argv[2], sys.argv[3], Path(sys.argv[4]), int(sys.argv[5]))
