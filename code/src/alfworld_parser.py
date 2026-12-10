"""Episode-local compatibility fixes for ALFWorld candidate generation."""
import string

from alfworld.agents.controller import OracleAgent
from alfworld.agents.utils import misc

_PUNCTUATION = str.maketrans("", "", string.punctuation)


def parse_objects(desc):
    # Match ALFWorld 0.4.2's list grammar, but remove only the leading article.
    # Global replacement also eats the last "a " in names such as "sofa 1".
    _, marker, items = desc.lower().replace(" and", ",").partition("you see ")
    if not marker:
        return []
    result = []
    for raw in items.partition("your task is to:")[0].split(","):
        item = raw.translate(_PUNCTUATION).strip().removeprefix("a ")
        if item:
            result.append(item)
    return result


def install_parser_fix():
    # Leave newer runtimes alone. Native command generation looks up this
    # module global for both the room introduction and each frame description.
    if misc.parse_objects("You see a sofa 1.") == ["sof1"]:
        misc.parse_objects = parse_objects


class ThorOracleAgent(OracleAgent):
    """Keep native candidate order and identifiers; inherit step unchanged."""

    def get_admissible_commands(self):
        commands = super().get_admissible_commands()
        if not self.inventory or not self.curr_recep:
            return commands
        obj = str(self.inventory[0]).lower()
        target = self.curr_recep
        # ALFWorld 0.4.2 suggests TextWorld's move spelling, which THOR
        # parses as PASS. Only change the generated placement template.
        move = f"move {obj} to {target}"
        put = f"put {obj} in/on {target}"
        return [put if candidate == move else candidate for candidate in commands]
