"""One ALFWorld AI2-THOR episode. JSON lines on a dedicated pipe."""
import os
import sys
import json
import random
import threading
from pathlib import Path
from types import SimpleNamespace

# Keep native Unity logs out of the protocol stream.
pipe = os.fdopen(os.dup(1), "w")
os.dup2(2, 1)
import cv2
import alfworld
from alfworld.env.thor_env import ThorEnv


def thread_failure(args):
    threading.__excepthook__(args)
    os._exit(1)  # AI2-THOR otherwise waits indefinitely for a failed Unity child.


def commands(meta, labels):
    choices = {v: (v, "") for v in
               ("MoveAhead", "RotateLeft", "RotateRight", "LookUp", "LookDown")}
    held = {o["objectId"] for o in meta["inventoryObjects"]}
    for o in meta["objects"]:
        oid = o["objectId"]
        if not o["visible"] or oid in held:
            continue
        label = labels.setdefault(oid, f'{o["objectType"]}#{len(labels)+1}')
        verbs = []
        if o["openable"]:
            verbs.append("CloseObject" if o["isOpen"] else "OpenObject")
        if o.get("toggleable"):
            verbs.append("ToggleObjectOff" if o["isToggled"] else "ToggleObjectOn")
        if not held and o["pickupable"]:
            verbs.append("PickupObject")
        if held and o["receptacle"]:
            verbs.append("PutObject")
        for verb in verbs:
            choices[f"{verb} {label}"] = verb, oid
    return choices


def run(split, index, out):
    root = Path(os.environ["ALFWORLD_DATA"]) / "json_2.1.1" / split
    paths = sorted(p for p in root.glob("*/*/traj_data.json")
                   if "Sliced" not in str(p) and "movable" not in str(p))
    random.Random(42).shuffle(paths)
    data = json.loads(paths[index].read_text())
    scene = data["scene"]
    env = ThorEnv(build_path=os.environ["THOR_BIN"])
    try:
        env.reset(f'FloorPlan{scene["scene_num"]}')
        env.restore_scene(scene["object_poses"], scene["object_toggles"], scene["dirty_and_empty"])
        event = env.step(dict(scene["init_action"]))
        if not event.metadata["lastActionSuccess"]:
            raise RuntimeError(event.metadata["errorMessage"])
        rewards = Path(alfworld.__file__).parent / "agents/config/rewards.json"
        env.set_task(data, SimpleNamespace(reward_config=str(rewards)), reward_type="sparse")
        labels = {}
        step = 0
        while True:
            meta = env.last_event.metadata
            options = commands(meta, labels)
            frame = env.last_event.frame
            name = f"{step:04d}.png"
            if frame is None or frame.std() < 1 or not cv2.imwrite(str(out / name), frame[:, :, ::-1]):
                raise RuntimeError("Unity did not produce a valid RGB frame")
            won = bool(env.get_goal_satisfied())
            print(json.dumps(dict(game=data["task_id"], frame=name,
                instruction=data["turk_annotations"]["anns"][0]["task_desc"],
                commands=list(options), held=[o["objectType"] for o in meta["inventoryObjects"]],
                success=bool(event.metadata["lastActionSuccess"]),
                errorMessage=event.metadata.get("errorMessage") or "", won=won)), file=pipe, flush=True)
            if won:
                break
            line = sys.stdin.readline()
            if not line:
                break
            verb, oid = options[json.loads(line)]
            event, _ = env.to_thor_api_exec(verb, oid)
            step += 1
    finally:
        env.stop()


if __name__ == "__main__":
    threading.excepthook = thread_failure
    run(sys.argv[1], int(sys.argv[2]), Path(sys.argv[3]))
