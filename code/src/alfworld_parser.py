"""Episode-local compatibility fixes for ALFWorld candidate generation."""
import string

from alfworld.agents.controller import OracleAgent
from alfworld.agents.utils import misc
from alfworld.gen import constants

_PUNCTUATION = str.maketrans("", "", string.punctuation.replace("-", ""))
_SLICEABLE = {name.removesuffix("Sliced").lower() for name in constants.OBJECTS_WSLICED if name.endswith("Sliced")}


def parse_objects(desc):
    # Match ALFWorld 0.4.2's list grammar, but remove only the leading article.
    # Global replacement also eats the last "a " in names such as "sofa 1".
    _, marker, items = desc.lower().replace(" and", ",").partition("you see ")
    if not marker:
        return []
    result = []
    for raw in items.partition("your task is to:")[0].split(","):
        item = raw.translate(_PUNCTUATION).strip().removeprefix("a ")
        if item and item != "nothing":
            result.append(item)
    return result


def install_parser_fix():
    # Leave newer runtimes alone. Native command generation looks up this
    # module global for both the room introduction and each frame description.
    probe = "You see a sofa 1, and a sliced-apple 2."
    if (misc.parse_objects(probe) != ["sofa 1", "sliced-apple 2"]
            or misc.parse_objects("You see nothing.")):
        misc.parse_objects = parse_objects


class ThorOracleAgent(OracleAgent):
    """Keep native candidate order and identifiers; inherit step unchanged."""

    def get_admissible_commands(self):
        # SliceObject replaces the whole item with new IDs. Refresh only this
        # frame from the existing observation, without stepping the simulator.
        obj = str(self.inventory[0]).lower() if self.inventory else ""
        knife = obj.partition(" ")[0] in {"knife", "butterknife"}
        if knife:
            self._refresh_slices()
        # Oracle 0.4.2 lists help but dispatches it to PASS.
        commands = super().get_admissible_commands()
        if "help" in commands and self.parse_command("help")["action"] == self.Action.PASS:
            commands = [c for c in commands if c != "help"]
        if not self.inventory or not self.curr_recep:
            return commands
        target = self.curr_recep
        # ALFWorld 0.4.2 suggests TextWorld's move spelling, which THOR
        # parses as PASS. Only change the generated placement template.
        move = f"move {obj} to {target}"
        put = f"put {obj} in/on {target}"
        commands = [put if candidate == move else candidate for candidate in commands]
        if knife:
            # Native code incorrectly looks for knives among room receptacles.
            # Keep the same observed object names used by take/examine.
            for item in misc.parse_objects(self.frame_desc):
                if item.partition(" ")[0] in _SLICEABLE:
                    command = f"slice {item} with {obj}"
                    if command not in commands:
                        commands.append(command)
        return commands

    def _refresh_slices(self):
        event = self.env.last_event
        if event.metadata.get("lastAction") != "SliceObject" or not event.metadata.get("lastActionSuccess"):
            return
        if event.metadata is getattr(self, "_slice_metadata", None):
            return
        recep = self.get_object(self.curr_recep, self.receptacles)
        if recep:
            self.visible_objects, self.frame_desc = self.print_frame(recep, self.curr_loc)
            self._slice_metadata = event.metadata
