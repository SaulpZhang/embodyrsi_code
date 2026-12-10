"""Run with python -B code/src/train_sampling_test.py."""
import unittest
from collections import Counter
from pathlib import Path

from train_sampling import sample_train


def task(kind, scene, trial):
    return Path(f"{kind}-Cup-None-Table-{scene}/trial_{trial}/traj_data.json")


class SamplingTest(unittest.TestCase):
    def test_interleaving_and_cap(self):
        paths = [task(kind, scene, trial) for kind in ("a", "b", "c")
                 for scene in range(3) for trial in range(2)]
        paths.append(task("d", 4, 0))
        short = sample_train(paths, 3)
        medium = sample_train(paths, 4)
        all_trials = sample_train(reversed(paths), 100)
        self.assertEqual(short, medium[:len(short)])
        self.assertEqual(medium, all_trials[:len(medium)])
        self.assertCountEqual(all_trials, paths)
        self.assertEqual(len({p.parent.parent for p in short}), 10)
        kinds = [p.parent.parent.name.split("-")[0] for p in medium]
        self.assertCountEqual(kinds[:4], "abcd")
        for start in (4, 7, 10):
            self.assertCountEqual(kinds[start:start+3], "abc")
        self.assertEqual(Counter(kinds), {"a": 4, "b": 4, "c": 4, "d": 1})

    def test_prioritize_new_scenes(self):
        paths = [task(kind, scene, 0) for kind in ("a", "b") for scene in range(4)]
        sample = sample_train(paths, 2)
        self.assertEqual(len({p.parent.parent.name.split("-")[-1] for p in sample}), 4)


if __name__ == "__main__":
    unittest.main()
