"""Run in the project image with python src/oracle_adapter_test.py."""
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch
from alfworld.agents.controller import OracleAgent
from oracle_adapter import controller_command, execute


class AdapterTests(unittest.TestCase):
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


if __name__ == "__main__":
    unittest.main()
