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
from oracle_adapter import result_error
from alfworld_parser import ThorOracleAgent, install_parser_fix

FRAME_SIZE = 512


def startup_progress(stage, **detail):
    print(json.dumps(dict(type="thor_startup_progress", stage=stage, **detail)), file=pipe, flush=True)


class StartupThorEnv(ThorEnv):
    exploring = False
    viewpoints = 0

    def step(self, action, *args, **kwargs):
        event = super().step(action, *args, **kwargs)
        if self.exploring and action.get("action") == "TeleportFull":
            self.viewpoints += 1
            startup_progress("oracle_viewpoint", completed=self.viewpoints)
        return event


def thread_failure(args):
    threading.__excepthook__(args)
    os._exit(1)  # AI2-THOR otherwise waits indefinitely for a failed Unity child.


def run(split, index, out):
    install_parser_fix()
    root = Path(os.environ["ALFWORLD_DATA"]) / "json_2.1.1" / split
    manifest = os.environ.get("EMBODY_EVAL_MANIFEST")
    if not manifest and split == "valid_unseen":
        # Older eval_unseen.sh processes can still be running during an upgrade.
        manifest = os.environ.get("EMBODY_UNSEEN_MANIFEST")
    if manifest:
        entry = json.loads(Path(manifest).read_text())[index]
        path = root / entry["path"]
        if entry["index"] != index or root.resolve() not in path.resolve().parents:
            raise ValueError("Invalid evaluation manifest entry")
        data = json.loads(path.read_text())
        if data["task_id"] != entry["game"]:
            raise ValueError("Dataset no longer matches the evaluation manifest")
    else:
        paths = sorted(p for p in root.glob("*/*/traj_data.json")
                       if "Sliced" not in str(p) and "movable" not in str(p))
        random.Random(42).shuffle(paths)
        path = paths[index]
        data = json.loads(path.read_text())
    # --resilience-fix overlays this file onto pre-template snapshots. Keep
    # their original goal and avoid importing a module absent from the snapshot.
    if os.environ.get("EMBODY_LEGACY_REVIEW") == "1":
        instruction = data["turk_annotations"]["anns"][0]["task_desc"]
    else:
        from task_instruction import task_instruction
        instruction = task_instruction(data["task_type"], data["pddl_params"])

    scene = data["scene"]
    env = StartupThorEnv(build_path=os.environ["THOR_BIN"],
                  player_screen_width=FRAME_SIZE, player_screen_height=FRAME_SIZE)
    try:
        startup_progress("unity_started")
        env.reset(f'FloorPlan{scene["scene_num"]}')
        startup_progress("scene_reset")
        env.restore_scene(scene["object_poses"], scene["object_toggles"], scene["dirty_and_empty"])
        startup_progress("scene_restored")
        event = env.step(dict(scene["init_action"]))
        if not event.metadata["lastActionSuccess"]:
            raise RuntimeError(event.metadata["errorMessage"])
        rewards = Path(alfworld.__file__).parent / "agents/config/rewards.json"
        env.set_task(data, SimpleNamespace(reward_config=str(rewards)), reward_type="sparse")
        startup_progress("task_initialized")
        env.exploring = True
        try:
            controller = ThorOracleAgent(env, data, str(path.parent), load_receps=False, debug=False)
        finally:
            env.exploring = False
        startup_progress("oracle_ready")
        # Scene exploration moves the camera. Return to the dataset start pose.
        event = env.step(dict(scene["init_action"]))
        if not event.metadata["lastActionSuccess"]:
            raise RuntimeError(event.metadata["errorMessage"])
        feedback = ""
        success = True
        error = ""
        step = 0
        while True:
            meta = env.last_event.metadata
            options = controller.get_admissible_commands()
            frame = env.last_event.frame
            name = f"{step:04d}.png"
            if frame is None or frame.std() < 1 or not cv2.imwrite(str(out / name), frame[:, :, ::-1]):
                raise RuntimeError("Unity did not produce a valid RGB frame")
            won = bool(env.get_goal_satisfied())
            met, total = env.get_goal_conditions_met()
            print(json.dumps(dict(game=data["task_id"], frame=name,
                instruction=instruction,
                controller="OracleAgent", feedback=feedback, commands=options, held=[o["objectType"] for o in meta["inventoryObjects"]],
                success=success, goal_conditions_met=int(met), goal_conditions_total=int(total),
                errorMessage=error, won=won)), file=pipe, flush=True)
            if won:
                break
            line = sys.stdin.readline()
            if not line:
                break
            action = json.loads(line)
            before = env.last_event
            feedback = controller.step(action)
            # Report the native result only. A text-only command has no new THOR event.
            detail = env.last_event.metadata.get("errorMessage", "") if env.last_event is not before else ""
            error = result_error(feedback, detail)
            success = not error
            step += 1
    finally:
        env.stop()


if __name__ == "__main__":
    threading.excepthook = thread_failure
    run(sys.argv[1], int(sys.argv[2]), Path(sys.argv[3]))
