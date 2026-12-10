"""Run in the project image with python src/oracle_adapter_test.py."""
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch
from alfworld.agents.controller import OracleAgent
from oracle_adapter import controller_command, execute


class AdapterTests(unittest.TestCase):
    def test_blocked_return_reports_failure_and_invalidates_target(self):
        from oracle_adapter import restore_pose
        controller = Mock()
        agent = dict(position=dict(x=1, y=0, z=1), rotation=dict(y=90), cameraHorizon=30)
        event = SimpleNamespace(metadata=dict(agent=agent, lastActionSuccess=False,
                                              errorMessage='hand object collision'))
        controller.navigate.return_value = controller.env.last_event = event
        controller.curr_recep = 'cabinet 3'
        controller.visible_objects = ['pot 1']
        with patch('oracle_adapter.approach_lamp', side_effect=lambda c, t: restore_pose(c, agent)):
            feedback, error = execute(controller, 'use desklamp 1')
        self.assertIn('hand object collision', error)
        self.assertEqual(feedback, error)
        self.assertEqual(controller.curr_recep, 'nothing')
        self.assertEqual(controller.curr_loc['x'], 1)
        self.assertEqual(controller.visible_objects, [])
        self.assertEqual(controller.frame_desc, '')

    def test_placement_roundtrip(self):
        oracle = object.__new__(OracleAgent)
        for obj, dest in [("book 1", "armchair 1"), ("potato 2", "fridge 1"),
                          ("spraybottle 10", "cabinet 12")]:
            cmd = controller_command(f"move {obj} to {dest}")
            parsed = oracle.parse_command(cmd)
            self.assertEqual(parsed["action"], oracle.Action.PUT)
            self.assertEqual((parsed["obj"], parsed["tar"]), (obj, dest))

    def test_unrelated_commands(self):
        for cmd in ["go to fridge 1", "take book 1 from bed 1", "use floorlamp 1",
                    "clean soapbar 1 with sinkbasin 1", "heat cup 1 with microwave 1",
                    "cool pot 1 with fridge 1", "look", "inventory"]:
            self.assertEqual(controller_command(cmd), cmd)

    def test_non_geometric_failure_is_not_retried(self):
        oracle = Mock()
        oracle.get_object.return_value = None
        def fail(command):
            oracle.env.last_event = SimpleNamespace(metadata={"errorMessage": "Drawer closed"})
            return "Nothing happens."
        oracle.step.side_effect = fail
        self.assertEqual(execute(oracle, "move book 1 to drawer 2")[1], "Drawer closed")
        oracle.step.assert_called_once_with("put book 1 in/on drawer 2")
        oracle.navigate.assert_not_called()

    def test_unreachable_lamp_does_not_toggle(self):
        oracle = Mock()
        with patch("oracle_adapter.approach_lamp", return_value=False):
            _, error = execute(oracle, "use floorlamp 1")
        self.assertIn("Cannot reach", error)
        oracle.step.assert_not_called()

    def test_malformed_placement(self):
        with self.assertRaises(ValueError):
            controller_command("move book 1")




class CommandTests(unittest.TestCase):
    def setUp(self):
        o = self.o = object.__new__(OracleAgent)
        o.intro = "You see a sofa 1, a drawer 1, and a cabinet 1."
        o.curr_recep = "drawer 1"
        o.curr_loc = {"x": 1}
        o.frame_desc = "In the drawer 1, you see nothing."
        o.feedback = ""
        o.inventory = []
        o.visible_objects = []
        o.receptacles = {name:dict(num_id=name, object_id=name, locs={}, closed=None)
                         for name in ["sofa 1", "drawer 1", "cabinet 1"]}
        o.objects = {"spatula 1":dict(num_id="spatula 1", object_id="spatula 1")}
        o.debug = False
        self.drawer = dict(objectId="drawer 1", openable=True, isOpen=False)
        o.env = SimpleNamespace(last_event=SimpleNamespace(metadata=dict(
            objects=[self.drawer,dict(objectId="spatula 1",pickupable=True)],inventoryObjects=[])))

    def options(self):
        from oracle_adapter import admissible
        return admissible(self.o)

    def test_real_parser_aliases(self):
        self.assertIn("go to sofa 1", self.options())
        self.assertNotIn("go to sof1", self.options())
        self.drawer["isOpen"] = True
        self.o.visible_objects = ["spatula 1"]
        self.o.frame_desc = "In the drawer 1, you see a spatula 1."
        self.assertIn("take spatula 1 from drawer 1", self.options())

    def test_no_noops_or_invalid_targets(self):
        self.assertNotIn("take nothing from drawer 1", self.options())
        self.assertNotIn("help", self.options())
        self.assertIn("open drawer 1", self.options())
        self.assertNotIn("close drawer 1", self.options())
        self.drawer["isOpen"] = True
        self.assertNotIn("open drawer 1", self.options())
        self.assertIn("close drawer 1", self.options())

    def test_stale_frame_after_close(self):
        self.o.visible_objects = ["spatula 1"]
        self.o.frame_desc = "You see a spatula 1."
        self.assertFalse(any(c.startswith("take ") for c in self.options()))

    def test_look_uses_current_view(self):
        self.drawer["isOpen"] = True
        self.o.print_frame = lambda *_: (["spatula 1"], "You see a spatula 1.")
        feedback, error = execute(self.o, "look")
        self.assertFalse(error)
        self.assertIn("spatula 1", feedback)
        self.drawer["isOpen"] = False
        feedback, error = execute(self.o, "examine drawer 1")
        self.assertIn("closed", feedback)
        self.assertNotIn("spatula", feedback)

    def test_physical_state_beats_macro_text(self):
        o = self.o
        o.env.last_event.metadata["inventoryObjects"] = [{"objectId": "spatula 1"}]
        o.env.cleaned_objects = set()
        o.step = lambda _: "You clean the spatula 1 using the sinkbasin 1."
        _, error = execute(o, "clean spatula 1 with sinkbasin 1")
        self.assertTrue(error)

    def test_failed_navigation(self):
        o = self.o
        def failed(_):
            o.env.last_event = SimpleNamespace(metadata=dict(o.env.last_event.metadata,
                lastActionSuccess=False, errorMessage="collision"))
            return o.env.last_event
        o.navigate = failed
        o.print_frame = lambda *_: (["spatula 1"], "You see a spatula 1.")
        result = execute(o, "go to sofa 1")
        self.assertEqual(result[1], "collision")
        self.assertEqual(o.curr_recep, "drawer 1")
        self.assertEqual(o.visible_objects, [])

    def test_compound_target_and_inventory(self):
        o = self.o
        o.intro = "You see a sink 1, a sinkbasin 1, and a bathtub 1."
        o.curr_recep = "sinkbasin 1"
        o.receptacles = {n:dict(num_id=n, object_id=n, closed=None)
                         for n in ("sink 1", "sinkbasin 1", "bathtub 1")}
        o.inventory = ["spatula 1"]
        o.env.last_event.metadata["inventoryObjects"] = [dict(objectId="spatula 1")]
        self.assertEqual([c for c in self.options() if c.startswith("clean ")],
                         ["clean spatula 1 with sinkbasin 1"])
        o.env.last_event.metadata["inventoryObjects"] = []
        self.assertFalse(any(c.startswith("move ") for c in self.options()))


if __name__ == "__main__":
    unittest.main()
