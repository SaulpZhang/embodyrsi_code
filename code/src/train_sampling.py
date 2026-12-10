"""Deterministic, interleaved sampling of ALFWorld training trials."""
from collections import Counter, defaultdict
import random


def sample_train(paths, per_type, seed=42):
    if per_type < 1:
        raise ValueError("TRAIN_TASKS_PER_TYPE must be a positive integer")
    trials = defaultdict(list)
    for path in sorted(paths):
        # task_type-object-movable_receptacle-receptacle-scene/trial/traj_data.json
        key = tuple(path.parent.parent.name.split("-"))
        if len(key) != 5:
            raise ValueError(f"Unexpected ALFWorld task directory: {path.parent.parent.name}")
        trials[key].append(path)

    rng = random.Random(seed)
    trial_rng = random.Random(seed)
    groups = defaultdict(list)
    totals = Counter()
    for key, variants in trials.items():
        trial_rng.shuffle(variants)
        groups[key[0]].append(key)
        totals[key[0]] += len(variants)

    scenes = Counter()
    type_scenes = Counter()
    objects = Counter()
    receptacles = Counter()
    selected = []

    def priority(key):
        kind, obj, movable, receptacle, scene = key
        return (scenes[scene] > 0, type_scenes[kind, scene], objects[kind, obj],
                scenes[scene], receptacles[kind, movable, receptacle], rng.random())

    # Use each combination once before drawing another trial from it.
    # Larger quotas extend the same sequence, including when a type runs out.
    pools = {}
    for round_index in range(min(per_type, max(totals.values(), default=0))):
        order = sorted(kind for kind in groups if round_index < totals[kind])
        rng.shuffle(order)
        for kind in order:
            if not pools.get(kind):
                pools[kind] = [key for key in groups[kind] if trials[key]]
            key = min(pools[kind], key=priority)
            pools[kind].remove(key)
            selected.append(trials[key].pop())
            _, obj, movable, receptacle, scene = key
            scenes[scene] += 1
            type_scenes[kind, scene] += 1
            objects[kind, obj] += 1
            receptacles[kind, movable, receptacle] += 1
    return selected
