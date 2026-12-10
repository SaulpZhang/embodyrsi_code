"""Format feedback after execution. No policy or command translation."""


def result_error(feedback, detail=""):
    if (feedback or "").strip().casefold().rstrip(".") == "nothing happens":
        hint = ("Action failed. Choose a correct action from the latest commands "
                "and submit one exact entry, including numbers, via alfworld_action.")
        return f"{detail} {hint}" if detail else hint
    return "" if feedback else detail or "No controller feedback"


# Compatibility with archived runners that import these two names.
def admissible(controller):
    return controller.get_admissible_commands()


def execute(controller, action):
    feedback = controller.step(action)
    return feedback, result_error(feedback)
