"""Regression tests for native instruction selection, without Unity."""
import random
import unittest
from unittest.mock import patch

from alfworld.agents.utils import misc
from alfworld.gen.goal_library import gdict

from task_instruction import task_instruction


def trial(key, task, obj, parent="", *, sliced=False, light="", container=""):
    return dict(task_id=key, task_type=task,
                pddl_params=dict(object_target=obj, parent_target=parent,
                                 object_sliced=sliced, toggle_target=light,
                                 mrecep_target=container))


LAMP = trial("trial_T20190909_032758_971610", "look_at_obj_in_light", "RemoteControl",
             light="FloorLamp")
APPLE = trial("trial_T20190908_055159_132487", "pick_cool_then_place_in_recep", "Apple",
              "Microwave", sliced=True)


class NativeGoals(unittest.TestCase):
    def test_returns_native_result_verbatim(self):
        with patch.object(misc, "get_templated_task_desc", return_value="native text") as native:
            self.assertEqual(task_instruction(LAMP), "native text")
            native.assert_called_once_with(LAMP)

    def test_native_templates_and_seed_across_task_types(self):
        cases = [LAMP, APPLE,
                 trial("soap", "pick_clean_then_place_in_recep", "SoapBar", "Cabinet"),
                 trial("paper", "pick_and_place_simple", "Newspaper", "Sofa"),
                 trial("hot", "pick_heat_then_place_in_recep", "Potato", "Plate"),
                 trial("pair", "pick_two_obj_and_place", "Tomato", "Fridge", sliced=True),
                 trial("nested", "pick_and_place_with_movable_recep", "ButterKnife",
                       "DiningTable", container="Bowl")]
        for data in cases:
            with self.subTest(task=data["task_type"]):
                p = data["pddl_params"]
                key = data["task_type"] + ("_slice" if p["object_sliced"] else "")
                template = random.Random("42:" + data["task_id"]).choice(gdict[key]["templates"])
                expected = template.format(obj=p["object_target"].lower(),
                                           recep=p["parent_target"].lower(),
                                           toggle=p["toggle_target"].lower(),
                                           mrecep=p["mrecep_target"].lower())
                self.assertEqual(task_instruction(data), expected)

    def test_order_and_global_rng_are_independent(self):
        state = random.getstate()
        self.addCleanup(random.setstate, state)
        first = [task_instruction(t) for t in (LAMP, APPLE)]
        self.assertEqual(random.getstate(), state)
        random.seed(1234)
        random.random()
        self.assertEqual([task_instruction(t) for t in (APPLE, LAMP)], first[::-1])

    def test_restore_rng_even_when_native_generation_fails(self):
        state = random.getstate()
        with self.assertRaises(KeyError):
            task_instruction(dict(task_id="missing-fields"))
        self.assertEqual(random.getstate(), state)


if __name__ == "__main__":
    unittest.main()
