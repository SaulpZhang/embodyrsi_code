"""Check native controller forwarding and failure feedback without launching Unity."""
import unittest
from unittest.mock import Mock

from oracle_adapter import admissible, execute, result_error


class DirectCommands(unittest.TestCase):
    def test_command_is_not_rewritten_or_retried(self):
        for command in ["  go to sofa 1  ", "move pot 1 to shelf 1", "use desklamp 1",
                        "look", "clean potato 1 with sink 1", "unknown", ""]:
            controller = Mock()
            controller.step.return_value = "Nothing happens."
            feedback, error = execute(controller, command)
            controller.step.assert_called_once_with(command)
            controller.get_admissible_commands.assert_not_called()
            self.assertEqual(feedback, "Nothing happens.")
            self.assertIn("latest commands", error)
            self.assertIn("alfworld_action", error)

    def test_preserves_options_and_detail(self):
        controller = Mock()
        options = ["look", "look", "go to sof1"]
        controller.get_admissible_commands.return_value = options
        self.assertIs(admissible(controller), options)
        for feedback in ["Nothing happens.", "Nothing happens", " Nothing happens. "]:
            error = result_error(feedback, "No valid positions")
            self.assertIn("No valid positions", error)
            self.assertIn("commands", error)
        self.assertEqual(result_error("You are carrying a pot."), "")
        self.assertTrue(result_error(""))


if __name__ == "__main__":
    unittest.main()
