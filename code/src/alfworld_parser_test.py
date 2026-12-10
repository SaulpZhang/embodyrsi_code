"""Exercise the native candidate generator without starting Unity."""
import unittest
from unittest.mock import patch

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
        self.assertEqual(agent.get_admissible_commands(), OracleAgent.get_admissible_commands(agent))
        self.assertIs(ThorOracleAgent.step, OracleAgent.step)
        for obj in ("newspaper 1", "mug 23", "sliced-apple 12"):
            agent.inventory = [obj]
            expected = OracleAgent.get_admissible_commands(agent)
            put = f"put {obj} in/on countertop 12"
            expected[expected.index(f"move {obj} to countertop 12")] = put
            self.assertEqual(agent.get_admissible_commands(), expected)
            self.assertEqual(agent.parse_command(put), dict(action=agent.Action.PUT,
                             obj=obj, rel="in/on", tar="countertop 12"))


if __name__ == "__main__":
    unittest.main()
