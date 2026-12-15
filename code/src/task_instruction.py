"""Describe the final state, without using scene data or an expert action plan."""
import re


def _name(params, field):
    value = params[field]
    if not value or not value.isalpha():
        raise ValueError(f"Invalid ALFWorld goal class for {field}: {value!r}")
    return re.sub(r"(?<=[a-z])(?=[A-Z])", " ", value).lower()


def _single(noun):
    return ("an " if noun[0] in "aeiou" else "a ") + noun


def _location(target, *, same=False):
    # THOR uses a single containment relation for both surfaces and containers.
    inside = {"bathtub basin", "cabinet", "coffee machine", "drawer", "fridge",
              "garbage can", "microwave", "safe", "sink basin"}
    prep = "in" if target in inside else "on"
    return prep + " " + ("the same " + target if same else _single(target))


def task_instruction(task_type, params):
    """Use the same target classes as ALFWorld's goal_conditions_met."""
    obj = _name(params, "object_target")
    sliced = params["object_sliced"]
    if not isinstance(sliced, bool):
        raise ValueError("Expected a boolean object_sliced")
    item = f"slice of {obj}" if sliced else obj

    if task_type == "look_at_obj_in_light":
        light = _name(params, "toggle_target")
        return f"Hold {_single(item)} while {_single(light)} is switched on and visible."

    parent = _name(params, "parent_target")
    if task_type == "pick_two_obj_and_place":
        both = f"two separate slices of {obj}" if sliced else f'two distinct objects of type "{obj}"'
        return f"Place {both} {_location(parent, same=True)}."
    destination = _location(parent)
    if task_type == "pick_and_place_with_movable_recep":
        container = _name(params, "mrecep_target")
        return f"Place {_single(container)} containing {_single(item)} {destination}."

    state = {
        "pick_and_place_simple": "",
        "pick_clean_then_place_in_recep": "clean ",
        "pick_heat_then_place_in_recep": "heated ",
        "pick_cool_then_place_in_recep": "cooled ",
    }[task_type]
    article = "some " if item in {"bread", "lettuce", "toilet paper"} else ""
    described = article + state + item if article else _single(state + item)
    return f"Place {described} {destination}."
