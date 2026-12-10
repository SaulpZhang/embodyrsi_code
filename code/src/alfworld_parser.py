"""Episode-local compatibility fix for ALFWorld's English object list parser."""
import string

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
