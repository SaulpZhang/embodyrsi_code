"""Task text must encode goal semantics, never a demonstration or a scene."""
import unittest

from task_instruction import task_instruction


class GoalText(unittest.TestCase):
    def test_lamp_missing_remote_in_first_annotation(self):
        # valid_unseen trial_T20190909_032758_971610
        params = dict(object_target="RemoteControl", toggle_target="FloorLamp",
                      parent_target="", object_sliced=False, mrecep_target="")
        self.assertEqual(task_instruction("look_at_obj_in_light", params),
                         "Hold a remote control while a floor lamp is switched on and visible.")

    def test_placement_and_treatment_are_composed_with_slicing(self):
        tasks = {"pick_and_place_simple": "", "pick_clean_then_place_in_recep": "clean ",
                 "pick_heat_then_place_in_recep": "heated ", "pick_cool_then_place_in_recep": "cooled "}
        for task, state in tasks.items():
            for sliced in (False, True):
                with self.subTest(task=task, sliced=sliced):
                    params = dict(object_target="Apple", parent_target="CoffeeTable", object_sliced=sliced)
                    item = "slice of apple" if sliced else "apple"
                    article = "a" if sliced or state else "an"
                    self.assertEqual(task_instruction(task, params),
                                     f"Place {article} {state}{item} on a coffee table.")

    def test_two_objects_share_one_destination(self):
        params = dict(object_target="Tomato", parent_target="Fridge", object_sliced=False)
        self.assertEqual(task_instruction("pick_two_obj_and_place", params),
                         'Place two distinct objects of type "tomato" in the same fridge.')
        params["object_sliced"] = True
        self.assertEqual(task_instruction("pick_two_obj_and_place", params),
                         "Place two separate slices of tomato in the same fridge.")

    def test_nested_goal(self):
        params = dict(object_target="Potato", mrecep_target="Bowl", parent_target="DiningTable",
                      object_sliced=True)
        self.assertEqual(task_instruction("pick_and_place_with_movable_recep", params),
                         "Place a bowl containing a slice of potato on a dining table.")

    def test_no_partial_or_instance_specific_lamp_goal(self):
        for obj in ("", "RemoteControl|1"):
            with self.assertRaises(ValueError):
                task_instruction("look_at_obj_in_light", dict(object_target=obj,
                                 toggle_target="DeskLamp", object_sliced=False))


if __name__ == "__main__":
    unittest.main()
