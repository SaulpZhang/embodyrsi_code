"""Offline regression tests for frozen evaluation recovery."""
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import run_cci as runner


class RecoveryTests(unittest.TestCase):
    def test_retry_then_advance_only_after_two_scene_failures(self):
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, {}):
            root = Path(temp)
            out = root/'runs/example'
            (out/'runner/code/src').mkdir(parents=True)
            (out/'runner/prompts').mkdir()
            (root/'json_2.1.1/valid_unseen').mkdir(parents=True)
            (root/'.env').touch()
            os.environ['ALFWORLD_DATA'] = temp
            group = out/'fixed'
            group.mkdir()
            cfg = dict(MODE='fixed', SPLIT='valid_unseen', EXPERIMENT='example',
                       SWANLAB_MODE='off', FROZEN_EVAL='true')
            runner.save(out/'config.json', dict(settings=cfg, hashes={}, swan_id='offline'))
            runner.save(out/'state.json', dict(next=0))
            tasks = [dict(game='a'), dict(game='b')]
            runner.save(out/'tasks.json', tasks)
            starts = []

            def episode(args, cwd, stdout, **kwargs):
                i = int(runner.read(cwd/'settings.json')['START'])
                starts.append(i)
                self.assertLessEqual(len(starts), 3)
                attempt = group/f'run-fixed-valid_unseen-{i}-{len(starts)}'
                attempt.mkdir()
                if i == 0:
                    (attempt/'0000.png').touch()
                    (attempt/'attempt.json').touch()
                    stdout.write(b'Error: THOR exited or timed out before observation\n')
                    return 1
                self.assertEqual(runner.cursor(out, cfg, tasks)[0], 1)
                runner.save(out/'state.json', dict(next=2, attempt=attempt.name, game='b'))
                return 0

            with (root/'lock').open('w') as guard, patch.object(runner, 'ROOT', root), \
                    patch.object(runner, 'allocate', return_value=(guard, 300)), \
                    patch.object(runner.subprocess, 'call', episode):
                runner.run(out, False, guard)
            self.assertEqual(starts, [0, 0, 1])
            record = runner.read(next(group.glob('*/failure.json')))
            self.assertFalse(record['success'])
            self.assertEqual(len(set(record['logs'])), 2)
            self.assertTrue(all((out/name).is_file() for name in record['logs']))
            self.assertEqual(runner.cursor(out, cfg, tasks)[0], 2)

    def test_unrelated_failures_do_not_advance(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)
            log = path/'log'
            log.write_text('Error: THOR exited or timed out before observation\n')
            self.assertIsNone(runner.thor_failure(1, log, {path}, True, True))
            (path/'0000.png').touch()
            (path/'attempt.json').touch()
            for args in [(130, True, True), (1, False, True), (1, True, False)]:
                rc, frozen, pending = args
                self.assertIsNone(runner.thor_failure(rc, log, {path}, frozen, pending))
            log.write_text('OSError: No space left\n' + log.read_text())
            self.assertIsNone(runner.thor_failure(1, log, {path}, True, True))
            log.write_text('Model unavailable')
            self.assertIsNone(runner.thor_failure(1, log, {path}, True, True))


if __name__ == '__main__':
    unittest.main()
