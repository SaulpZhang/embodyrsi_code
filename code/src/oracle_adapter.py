"""Bridge ALFWorld 0.4.2's admissible commands and its THOR Oracle parser."""
import re


def controller_command(command):
    # The policy sees the native "move" spelling. OracleAgent.parse_command
    # only recognizes "put", otherwise it silently returns Action.PASS.
    match = re.fullmatch(r"move (\S+ [0-9]+) to (\S+ [0-9]+)", command)
    if match:
        return f"put {match[1]} in/on {match[2]}"
    if command.startswith("move "):
        raise ValueError(f"Unsupported ALFWorld placement syntax: {command}")
    return command


def nearby(controller, obj):
    import math
    from pathlib import Path
    import numpy as np
    import alfworld.gen

    pos = obj["position"]
    scene = controller.traj_data["scene"]["scene_num"]
    grid = np.load(Path(alfworld.gen.__file__).parent / "layouts" / f"FloorPlan{scene}-layout.npy")
    candidates = []
    for x, z in grid:
        dx, dz = pos["x"] - float(x), pos["z"] - float(z)
        distance = math.hypot(dx, dz)
        if not 0.55 <= distance <= 1.35:
            continue
        angle = math.degrees(math.atan2(dx, dz)) % 360
        heading = round(angle / 90) * 90
        score = abs(distance - 0.95) + abs(angle-heading)/45
        candidates.append((score, float(x), float(z), heading % 360))
    return candidates


def approach_lamp(controller, target):
    """Use only the requested, already observed lamp and the THOR navigation grid."""

    env = controller.env
    meta = env.last_event.metadata
    obj = controller.get_object(target, controller.objects)
    if not obj or obj["object_type"] not in {"FloorLamp", "DeskLamp"}:
        return False
    oid = obj["object_id"]
    lamp = controller.get_obj_id_from_metadata(oid)
    if not lamp:
        return False
    if lamp["visible"]:
        return True
    agent = meta["agent"]
    loc = agent["position"]
    candidates = nearby(controller, lamp)
    for _, x, z, heading in sorted(candidates)[:12]:
        pose = dict(action="TeleportFull", x=x, y=loc["y"], z=z, rotation=heading,
                    horizon=0, rotateOnTeleport=False)
        event = controller.navigate(pose)
        if event.metadata["lastActionSuccess"]:
            current = controller.get_obj_id_from_metadata(oid)
            if current and current["visible"]:
                controller.curr_loc = pose
                controller.curr_recep = "nothing"
                controller.visible_objects = []
                controller.frame_desc = ""
                return True
    restore_pose(controller, agent)
    return False


def restore_pose(controller, agent):
    restored = controller.navigate(dict(action="TeleportFull", **agent["position"],
        rotation=agent["rotation"]["y"], horizon=agent["cameraHorizon"], rotateOnTeleport=False))
    if not restored.metadata["lastActionSuccess"]:
        raise RuntimeError("Could not restore THOR pose after navigation")


def retry_placement(controller, command):
    """Retry only geometric failures with the same held object and receptacle."""
    target = controller.parse_command(command)["tar"]
    if target != controller.curr_recep:
        return None
    oid = controller.get_object(target, controller.receptacles)["object_id"]
    obj = controller.get_obj_id_from_metadata(oid)
    meta = controller.env.last_event.metadata
    if not obj or not meta["inventoryObjects"]:
        return None
    agent = meta["agent"]
    held = meta["inventoryObjects"][0]["objectId"]
    # Sample different sides of the receptacle, not many near-identical poses.
    candidates = sorted(nearby(controller, obj))
    counts = {}
    for horizon, (_, x, z, heading) in ((h, pose) for h in (60, 30) for pose in candidates):
        if counts.get((horizon, heading), 0) >= 3:
            continue
        counts[horizon, heading] = counts.get((horizon, heading), 0) + 1
        pose = dict(action="TeleportFull", x=x, y=agent["position"]["y"], z=z,
                    rotation=heading, horizon=horizon, rotateOnTeleport=False)
        event = controller.navigate(pose)
        if not event.metadata["lastActionSuccess"]:
            continue
        current = controller.get_obj_id_from_metadata(oid)
        if not current or not current["visible"]:
            continue
        inventory = event.metadata["inventoryObjects"]
        if not inventory or inventory[0]["objectId"] != held:
            raise RuntimeError("Held object changed during placement navigation")
        feedback = controller.step(command)
        last = controller.env.last_event.metadata
        if last["lastActionSuccess"] and not last["inventoryObjects"]:
            controller.curr_loc = pose
            recep = controller.get_object(target, controller.receptacles)
            controller.visible_objects, controller.frame_desc = controller.print_frame(recep, pose)
            return feedback
        if "No valid positions" not in last.get("errorMessage", ""):
            break
    restore_pose(controller, agent)
    return None


def execute(controller, action):
    command = controller_command(action)
    if command.startswith("use "):
        target = command[4:]
        if not approach_lamp(controller, target):
            controller.feedback = "Nothing happens."
            return controller.feedback, f"Cannot reach {target} from a valid interaction pose."
        obj = controller.get_object(target, controller.objects)
        if controller.get_obj_id_from_metadata(obj["object_id"])["isToggled"]:
            controller.feedback = f"The {target} is already on."
            return controller.feedback, ""
    before = controller.env.last_event
    feedback = controller.step(command)
    event = controller.env.last_event
    if feedback and feedback.strip() != "Nothing happens.":
        return feedback, ""
    error = event.metadata.get("errorMessage") if event is not before else ""
    if command.startswith("put ") and "No valid positions" in (error or ""):
        placed = retry_placement(controller, command)
        if placed:
            return placed, ""
    return feedback, error or feedback or "No controller feedback"
