"""Reserve a new experiment directory, including concurrent same-mode starts."""
import argparse
from datetime import datetime, timezone
from pathlib import Path
import time


PREFIX = {"train": "train", "valid_seen": "valid", "valid_unseen": "test"}


def reserve(root, mode, split, dry=False):
    prefix = PREFIX[split]
    if not dry:
        root.mkdir(parents=True, exist_ok=True)
    while True:
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        name = f"{prefix}_{mode}_{stamp}"
        if dry:
            return name
        if any(root.glob(name + "_retry_*")):
            time.sleep(0.1)
            continue
        try:
            (root / name).mkdir(mode=0o700)
        except FileExistsError:
            time.sleep(0.1)
            continue
        return name


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=["full", "full_task", "full_cta", "full_alternating", "fixed", "evolving", "solo"])
    parser.add_argument("split", choices=PREFIX)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    print(reserve(Path("runs"), args.mode, args.split, args.dry_run))
