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


class PoseRestoreError(RuntimeError):
    """THOR rejected the return trip but still supplied a live observation."""


def _pose(agent):
    return dict(action="TeleportFull", **agent["position"], rotation=agent["rotation"]["y"],
                horizon=agent["cameraHorizon"], rotateOnTeleport=False)


def restore_pose(controller, agent):
    restored = controller.navigate(_pose(agent))
    if restored.metadata["lastActionSuccess"]:
        return
    # A blocked return (e.g. carrying a pot near an open cabinet) leaves
    # THOR at the last search pose. Never keep the old interaction target.
    actual = controller.env.last_event.metadata["agent"]
    controller.curr_loc = _pose(actual)
    controller.curr_recep = "nothing"
    controller.visible_objects, controller.frame_desc = [], ""
    detail = restored.metadata.get("errorMessage") or "return pose blocked"
    raise PoseRestoreError(f"Action failed. Could not restore the previous pose ({detail}). Navigate again.")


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
    try:
        return _execute(controller, action)
    except PoseRestoreError as exc:
        controller.feedback = str(exc)
        return controller.feedback, controller.feedback


def _execute(controller, action):
    command = controller_command(action)
    if command == "look" or (command.startswith("examine ") and command[8:] == controller.curr_recep):
        # BaseAgent's look always says "nothing", even at a full receptacle.
        name = controller.curr_recep
        recep = controller.get_object(name, controller.receptacles)
        if not recep:
            controller.feedback = "No receptacle selected. Inspect the current image or navigate to a location."
        else:
            state = controller.get_obj_id_from_metadata(recep["object_id"])
            if state and state.get("openable") and not state["isOpen"]:
                controller.visible_objects, controller.frame_desc = [], ""
                controller.feedback = f"The {name} is closed."
            else:
                controller.visible_objects, controller.frame_desc = controller.print_frame(recep, controller.curr_loc)
                controller.feedback = controller.frame_desc
        return controller.feedback, ""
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
    # Oracle mutates its logical location before checking TeleportFull.
    navigation = command.startswith("go to ")
    if navigation:
        previous = (controller.curr_loc, controller.curr_recep, controller.visible_objects,
                    controller.frame_desc, {k: v.copy() for k, v in controller.objects.items()})
    feedback = controller.step(command)
    event = controller.env.last_event
    if navigation and (event is before or not event.metadata["lastActionSuccess"]):
        (controller.curr_loc, controller.curr_recep, controller.visible_objects,
         controller.frame_desc, controller.objects) = previous
        error = event.metadata.get("errorMessage") if event is not before else ""
        return "Nothing happens.", error or "Navigation failed"
    if command.startswith(("open ", "close ", "put ", "heat ", "cool ", "clean ")):
        recep = controller.get_object(controller.curr_recep, controller.receptacles)
        if recep:
            state = controller.get_obj_id_from_metadata(recep["object_id"])
            if state and state.get("openable"):
                recep["closed"] = not state["isOpen"]
            if recep["closed"]:
                controller.visible_objects, controller.frame_desc = [], ""
            elif command.startswith(("put ", "clean ")) and event is not before:
                controller.visible_objects, controller.frame_desc = controller.print_frame(recep, controller.curr_loc)
    state_set = {"heat": "heated_objects", "cool": "cooled_objects",
                 "clean": "cleaned_objects"}.get(command.split()[0])
    if state_set:
        held = before.metadata["inventoryObjects"]
        after = event.metadata["inventoryObjects"]
        if not held or not after or held[0]["objectId"] != after[0]["objectId"]:
            return "Nothing happens.", "The operation did not return the same object to the hand."
        if held[0]["objectId"] not in getattr(controller.env, state_set):
            error = event.metadata.get("errorMessage") if event is not before else ""
            return "Nothing happens.", error or f"THOR did not confirm the requested {command.split()[0]} operation."
    if feedback and feedback.strip() != "Nothing happens.":
        return feedback, ""
    error = event.metadata.get("errorMessage") if event is not before else ""
    if command.startswith("put ") and "No valid positions" in (error or ""):
        placed = retry_placement(controller, command)
        if placed:
            return placed, ""
    return feedback, error or feedback or "No controller feedback"


def _labels(names):
    # ALFWorld parse_objects removes every "a ", including the end of
    # "sofa 1" and "spatula 1". Only repair names already known to Oracle.
    names = list(names)
    return {**{n.replace("a ", ""): n for n in names}, **{n: n for n in names}}


def admissible(controller):
    """Validate the native heuristic candidates against the current THOR state."""
    meta = controller.env.last_event.metadata
    objects = {x["objectId"]: x for x in meta["objects"]}
    inventory = {x["objectId"] for x in meta["inventoryObjects"]}
    controller.inventory = [v["num_id"] for k, v in controller.objects.items() if k in inventory]
    locations = _labels(r["num_id"] for r in controller.receptacles.values())
    visible = _labels(controller.visible_objects)
    current = controller.curr_recep
    receptacle = controller.get_object(current, controller.receptacles)
    container = objects.get(receptacle["object_id"], {}) if receptacle else {}
    closed = container.get("openable") and not container.get("isOpen")
    if container.get("openable"):
        receptacle["closed"] = closed
    options = {}
    for cmd in controller.get_admissible_commands():
        verb, _, arg = cmd.partition(" ")
        if verb == "go":
            target = locations.get(arg.removeprefix("to "))
            if not target or target == current:
                continue
            cmd = "go to " + target
        elif verb in ("take", "use"):
            target = visible.get(arg.partition(" from ")[0])
            obj = controller.get_object(target, controller.objects) if target else None
            state = objects.get(obj["object_id"], {}) if obj else {}
            if verb == "take":
                if closed or inventory or not state.get("pickupable"):
                    continue
                cmd = f"take {target} from {current}"
            else:
                if not state.get("toggleable") or (closed and not state.get("visible")):
                    continue
                cmd = "use " + target
        elif verb in ("open", "close"):
            if not container.get("openable") or (verb == "open") != closed:
                continue
        elif verb == "move" and closed:
            continue
        elif verb in ("heat", "cool", "clean"):
            # Native macros check the current location and open the appliance themselves.
            if arg.partition(" with ")[2] != current:
                continue
            if verb != "clean" and container.get("isOpen"):
                continue
        elif verb == "help":
            continue  # OracleAgent maps this to PASS
        if controller.parse_command(controller_command(cmd))["action"] != controller.Action.PASS:
            options[cmd] = None
    return list(options)
