"""Exercise the native candidate generator without starting Unity."""
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

from alfworld.agents.controller import OracleAgent
from alfworld.agents.utils import misc
from alfworld_parser import ThorOracleAgent, install_parser_fix, parse_objects


class ObjectNames(unittest.TestCase):
    def test_only_leading_article_is_removed(self):
        self.assertEqual(parse_objects("You see a sofa 1, a sofa 12, and a spatula 2. Your task is to: read."),
                         ["sofa 1", "sofa 12", "spatula 2"])
        self.assertEqual(parse_objects("You see a mug 1, a mug 1, and a table 2."), ["mug 1", "mug 1", "table 2"])
        self.assertEqual(parse_objects("Nothing happens."), [])

    def test_native_room_and_frame_candidates(self):
        with patch.object(misc, "parse_objects", misc.parse_objects):
            install_parser_fix()
            parser = misc.parse_objects
            install_parser_fix()
            self.assertIs(misc.parse_objects, parser)
            agent = OracleAgent.__new__(OracleAgent)
            agent.intro = "You see a sofa 1, and a countertop 1."
            agent.curr_recep = "countertop 1"
            agent.frame_desc = "You see a spatula 1, and a mug 1."
            agent.feedback = ""
            agent.inventory = []
            commands = agent.get_admissible_commands()
            self.assertIn("go to sofa 1", commands)
            self.assertNotIn("go to sof1", commands)
            self.assertIn("take spatula 1 from countertop 1", commands)
            self.assertIn("take mug 1 from countertop 1", commands)


class PlacementCandidates(unittest.TestCase):
    def test_only_placement_template_changes(self):
        agent = ThorOracleAgent.__new__(ThorOracleAgent)
        agent.intro = "You see a countertop 12, and a microwave 1."
        agent.curr_recep = "countertop 12"
        agent.frame_desc = "You see a mug 2."
        agent.feedback = ""
        agent.inventory = []
        self.assertEqual(agent.get_admissible_commands(), [c for c in OracleAgent.get_admissible_commands(agent) if c != "help"])
        self.assertIs(ThorOracleAgent.step, OracleAgent.step)
        for obj in ("newspaper 1", "mug 23", "sliced-apple 12"):
            agent.inventory = [obj]
            expected = [c for c in OracleAgent.get_admissible_commands(agent) if c != "help"]
            put = f"put {obj} in/on countertop 12"
            expected[expected.index(f"move {obj} to countertop 12")] = put
            self.assertEqual(agent.get_admissible_commands(), expected)
            self.assertEqual(agent.parse_command(put), dict(action=agent.Action.PUT,
                             obj=obj, rel="in/on", tar="countertop 12"))


class CandidateCompatibility(unittest.TestCase):
    def setUp(self):
        original = misc.parse_objects
        self.addCleanup(setattr, misc, "parse_objects", original)
        install_parser_fix()
        a = self.agent = ThorOracleAgent.__new__(ThorOracleAgent)
        a.intro = "You see a sofa 1, a cabinet 1, a fridge 1, a microwave 1, and a sinkbasin 1."
        a.curr_recep = "cabinet 1"
        a.inventory = []
        a.frame_desc = "You see a sliced-apple 2, a mug 1, and a tomato 12."
        a.feedback = ""
        a.env = SimpleNamespace(last_event=SimpleNamespace(metadata={}))
        a.curr_loc = []
        a.receptacles = {"cab": {"num_id": "cabinet 1"}}

    def test_names_empty_place_and_help(self):
        a = self.agent
        commands = a.get_admissible_commands()
        self.assertIn("take sliced-apple 2 from cabinet 1", commands)
        self.assertNotIn("take slicedapple 2 from cabinet 1", commands)
        self.assertEqual(a.parse_command("help")["action"], a.Action.PASS)
        self.assertNotIn("help", commands)
        a.frame_desc = "On the cabinet 1, you see nothing."
        for held in ([], ["knife 1"]):
            a.inventory = held
            self.assertFalse(any("nothing" in c for c in a.get_admissible_commands()))

    def test_knife_ids_and_unchanged_other_commands(self):
        a = self.agent
        for place in ("cabinet 1", "fridge 1", "microwave 1", "sinkbasin 1", "sofa 1"):
            a.curr_recep = place
            for held in ("", "mug 1", "knife 12", "butterknife 2"):
                a.inventory = [held] if held else []
                original = OracleAgent.get_admissible_commands(a)
                expected = [c for c in original if c != "help"]
                if held:
                    expected[expected.index(f"move {held} to {place}")] = f"put {held} in/on {place}"
                if held in ("knife 12", "butterknife 2"):
                    cmd = f"slice tomato 12 with {held}"
                    expected.append(cmd)
                    self.assertEqual(a.parse_command(cmd), dict(action=a.Action.SLICE, obj="tomato 12", rel="with", tar=held))
                self.assertEqual(a.get_admissible_commands(), expected)

    def test_refresh_only_after_successful_slice(self):
        a = self.agent
        a.inventory = ["knife 1"]
        a.print_frame = Mock(return_value=(["sliced-tomato 2"], "You see a sliced-tomato 2."))
        a.env.last_event.metadata = dict(lastAction="SliceObject", lastActionSuccess=False)
        self.assertIn("slice tomato 12 with knife 1", a.get_admissible_commands())
        a.print_frame.assert_not_called()
        a.env.last_event.metadata = dict(lastAction="SliceObject", lastActionSuccess=True)
        self.assertNotIn("slice tomato 12 with knife 1", a.get_admissible_commands())
        a.get_admissible_commands()
        a.print_frame.assert_called_once()
        a.inventory = []
        self.assertIn("take sliced-tomato 2 from cabinet 1", a.get_admissible_commands())


if __name__ == "__main__":
    unittest.main()
