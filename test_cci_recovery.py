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

    def test_training_failure_carries_only_committed_harness(self):
        with tempfile.TemporaryDirectory() as temp:
            out=Path(temp)
            cfg=dict(MODE="full", SPLIT="train", FROZEN_EVAL="false")
            tasks=[dict(game="a"),dict(game="b")]
            group=out/"full"
            seed=out/"runner/seed.json"
            seed.parent.mkdir()
            runner.save(seed,dict(TASK="original",CTA="reviewer"))
            runner.save(out/"state.json",dict(next=0))
            log=out/"episode.log"
            log.write_text("DecisionError: no tool submission")
            for i in range(2):
                attempt=group/f"run-full-train-{i}-trial"
                attempt.mkdir(parents=True)
                (attempt/"0000.png").touch()
                (attempt/"attempt.json").touch()
                runner.save(attempt/"decision-failure.json",dict(type="decision_failed",index=i))
                runner.save(group/"harness.json",dict(TASK="uncommitted"))
                failed=runner.isolated_failure(1,log,{attempt},True)
                self.assertEqual(failed,(attempt,"Agent decision failed"))
                runner.commit_failure(out,out,cfg,tasks,attempt,i,["first","retry"],failed[1])
                pos,_,saved=runner.cursor(out,cfg,tasks)
                self.assertEqual(pos,i+1)
                self.assertEqual(saved.read_bytes(),seed.read_bytes())
                self.assertEqual((group/"harness.json").read_bytes(),seed.read_bytes())
            saved.write_text("corrupt")
            with self.assertRaises(SystemExit):
                runner.cursor(out,cfg,tasks)

    def test_persistent_outage_stops_on_third_task(self):
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, {"ALFWORLD_DATA":temp}):
            root=Path(temp)
            out=root/"runs/example"
            (out/"runner/code/src").mkdir(parents=True)
            (out/"runner/prompts").mkdir()
            (root/"json_2.1.1/train").mkdir(parents=True)
            (root/".env").touch()
            group=out/"full"
            group.mkdir()
            cfg=dict(MODE="full",SPLIT="train",EXPERIMENT="example",SWANLAB_MODE="disabled",FROZEN_EVAL="false")
            runner.save(out/"config.json",dict(settings=cfg,hashes={},swan_id="offline"))
            runner.save(out/"state.json",dict(next=0))
            tasks=[dict(game=str(i)) for i in range(4)]
            runner.save(out/"tasks.json",tasks)
            starts=[]
            def episode(args,cwd,stdout,**kwargs):
                i=int(runner.read(cwd/"settings.json")["START"])
                starts.append(i)
                attempt=group/f"run-full-train-{i}-{len(starts)}"
                attempt.mkdir()
                (attempt/"attempt.json").touch()
                (attempt/"0000.png").touch()
                runner.save(attempt/"decision-failure.json",dict(type="decision_failed",index=i))
                return 1
            with (root/"lock").open("w") as guard, patch.object(runner,"ROOT",root), \
                    patch.object(runner,"allocate",return_value=(guard,300)), \
                    patch.object(runner.subprocess,"call",episode), self.assertRaises(SystemExit):
                runner.run(out,False,guard)
            self.assertEqual(starts,[0,0,1,1,2,2])
            self.assertEqual(runner.cursor(out,cfg,tasks)[0],2)

    def test_unrelated_failures_do_not_advance(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)
            log = path/'log'
            log.write_text('Error: THOR exited or timed out before observation\n')
            self.assertIsNone(runner.isolated_failure(1, log, {path}, True))
            (path/'attempt.json').touch()
            self.assertEqual(runner.isolated_failure(1, log, {path}, True), (path, 'THOR startup failed'))
            (path/'0000.png').touch()
            for rc, pending in [(130, True), (1, False)]:
                self.assertIsNone(runner.isolated_failure(rc, log, {path}, pending))
            log.write_text('OSError: No space left\n' + log.read_text())
            self.assertIsNone(runner.isolated_failure(1, log, {path}, True))
            log.write_text('Model unavailable')
            self.assertIsNone(runner.isolated_failure(1, log, {path}, True))


if __name__ == '__main__':
    unittest.main()
