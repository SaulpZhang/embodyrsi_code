"""CCI serial runner. One checkpoint transaction per episode, one private box pair per process."""
from contextlib import contextmanager
import argparse, fcntl, hashlib, json, os, pwd, re, shutil, subprocess, sys, tempfile, uuid
from datetime import datetime, timezone, timedelta
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path.cwd()
DUAL_MODES = {'full', 'full_task', 'full_cta', 'full_alternating'}
def check(ok, msg):
    if not ok:
        raise SystemExit(msg)

def read(p):
    return json.loads(p.read_bytes())

def digest(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()

def save(p, data):
    tmp = p.with_suffix(p.suffix+'.tmp')
    with tmp.open('wb') as f:
        f.write(data if isinstance(data, bytes) else json.dumps(data,indent=2).encode())
        f.flush()
        os.fsync(f.fileno())
    tmp.replace(p)

def lock(path):
    f = path.open('a')
    try:
        fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        f.close()
        return None
    return f

def allocate(tmp, roles):
    # Reserve a UID pair and display together. Never reuse the legacy 45001/2 pair.
    used = {e.pw_uid for e in pwd.getpwall()}
    for proc in Path('/proc').glob('[0-9]*'):
        try: used.add(proc.stat().st_uid)
        except FileNotFoundError: pass
    for n in range(256):
        base, display = 50000+2*n, 300+n
        if {base,base+1} & used or Path(f'/tmp/.X11-unix/X{display}').exists(): continue
        slot = lock(Path(f'/run/embody-slot-{n}.lock'))
        if slot: break
    else: raise SystemExit('No free agent UID/display slot')
    boxes = tmp/'boxes'
    boxes.mkdir()
    for role in roles:
        src = Path('/opt/boxes')/role
        dst = boxes/role
        dst.mkdir()
        dst.chmod(0o755)  # chroot root must remain searchable after dropping privileges
        for item in src.iterdir():
            if item.name != 'work':
                subprocess.run(['cp','-a','--reflink=auto',item,dst],check=True)
        if not (dst/'dev/null').exists():
            subprocess.run(['mknod','-m','666',dst/'dev/null','c','1','3'],check=True)
    os.environ.update(EMBODY_BOX_ROOT=str(boxes), EMBODY_UID_BASE=str(base))
    return slot, display

def settings(env):
    values=json.loads(subprocess.check_output(['node','-e',
        'process.stdout.write(JSON.stringify(require("node:util").parseEnv(require("node:fs").readFileSync(process.argv[1],"utf8"))))',env]))
    keys='TASK_MODEL CTA_MODEL TASK_BASE_URL CTA_BASE_URL TASK_THINKING CTA_THINKING MAX_STEPS MAX_CALLS TEMPERATURE REPETITION_PENALTY MAX_OUTPUT_TOKENS SWANLAB_MODE SWANLAB_PROJECT'.split()
    cfg={k:values.get(k) for k in keys}
    if 'TRAIN_TASKS_PER_TYPE' in values:
        cfg['TRAIN_TASKS_PER_TYPE'] = values['TRAIN_TASKS_PER_TYPE']
    cfg['SWANLAB_MODE']=values.get('SWANLAB_MODE','local')
    cfg['CTA_REVIEW_MODE']=values.get('CTA_REVIEW_MODE','adaptive')
    for k in ('TASK_BASE_URL','CTA_BASE_URL'):
        url=urlsplit(cfg[k] or '')
        check(not (url.username or url.password or url.query or url.fragment),'Credentials must use API_KEY fields')
    return cfg

def prior(out, group, mode, split, tasks, learn):
    # Legacy runs have no atomic cursor. Accept only consecutive final summaries.
    state={'next':0}
    for ep in sorted(group.glob(f'run-{mode}-{split}-*'),key=lambda p:int(p.name.split('-')[3])):
        events=ep/'events.jsonl'
        if not events.exists(): continue
        last=None
        with events.open('rb') as f:
            for line in f:
                if b'"elapsed_seconds"' in line:
                    try: last=json.loads(line)
                    except ValueError: pass
        if not last or 'elapsed_seconds' not in last: continue
        i=int(ep.name.split('-')[3])
        check(i==state['next'] and tasks[i]['game']==last['game'],'Ambiguous legacy progress')
        state=dict(next=i+1,attempt=ep.name,game=last['game'],checkpointHash=digest(ep/'updated.json') if learn else None)
    return state

def prepare(out, source, mode, split, frozen, legacy, dry):
    tasks=read(out/'tasks.json')
    group=out/('full' if mode=='solo' else mode)
    learn=not frozen
    cfg=settings(source/'.env')
    if mode in DUAL_MODES:
        if legacy:
            cfg['CTA_REVIEW_MODE']='always'
        check(cfg['CTA_REVIEW_MODE'] in ('always','adaptive'),'Invalid CTA_REVIEW_MODE')
    cfg.update(MODE=mode,SPLIT=split,EXPERIMENT=out.name,FROZEN_EVAL=str(frozen).lower(),EPISODES='1')
    state=prior(out,group,mode,split,tasks,learn) if legacy else {'next':0}
    if dry:
        print('Legacy preview only. Original code/config unavailable. Next task index:',state['next'])
        return
    cloud=out/'metrics'/mode/'cloud.json'
    stamp=datetime.now(timezone(timedelta(hours=8))).strftime('%Y%m%d%H%M%S')
    sid=read(cloud)['id'] if cloud.exists() else stamp+'_'+mode+'_'+uuid.uuid4().hex[:8]
    runner=out/'runner'
    runner.mkdir(exist_ok=True)
    for folder in ['code/src','prompts']:
        shutil.copytree(source/folder,runner/folder,dirs_exist_ok=True,ignore=shutil.ignore_patterns('__pycache__','.env*','*.key','*.pyc'))
    shutil.copyfile(source/'run_cci.py',runner/'run_cci.py')
    seed=group/'harness.json'
    if seed.exists() and (frozen or not state['next']):
        if legacy and learn:
            check(not list(group.glob('run-*/updated.json')),'Ambiguous first checkpoint, refusing to promote it')
        save(runner/'seed.json',seed.read_bytes())
    check(not frozen or mode=='fixed' or (runner/'seed.json').exists(),'Missing frozen seed')
    hashes={str(p.relative_to(out)):digest(p) for p in runner.rglob('*') if p.is_file()}
    hashes['tasks.json']=digest(out/'tasks.json')
    if split == 'train' and not legacy:
        hashes['valid_unseen/tasks.json'] = digest(out/'valid_unseen/tasks.json')
        save(out/'valid_unseen/state.json', {'next': 0})
    save(out/'state.json',state)
    save(out/'config.json',dict(settings=cfg,hashes=hashes,swan_id=sid,legacy=legacy,numbered_retries=not legacy))

def cursor(out, cfg, tasks, *, progress=None):
    state=read((progress or out)/'state.json')
    i=state['next']
    check(type(i)==int and 0<=i<=len(tasks),'Invalid cursor')
    mode=cfg['MODE']
    group=out/('full' if mode=='solo' else mode)
    seed=out/'runner/seed.json'
    if i:
        attempt=state['attempt']
        check('/' not in attempt and attempt.startswith(f"run-{mode}-{cfg['SPLIT']}-{i-1}-") and state['game']==tasks[i-1]['game'],'Cursor mismatch')
        if cfg['FROZEN_EVAL']=='false':
            seed=group/attempt/'updated.json'
            check(digest(seed)==state['checkpointHash'],'Committed checkpoint damaged')
    return i,group,seed

def isolated_failure(rc, log, fresh, pending):
    # Only a live scene may advance the cursor. Allow one restart before
    # the first frame, but never skip startup, storage errors or signals.
    if rc != 1 or not pending or len(fresh) != 1:
        return None
    attempt = next(iter(fresh))
    if not (attempt/'attempt.json').is_file():
        return None
    with log.open('rb') as stream:
        stream.seek(max(0, log.stat().st_size - 65536))
        tail = stream.read()
    if any(e in tail for e in (b'OSError:', b'PermissionError:', b'MemoryError:',
                                b'No space left', b'KeyboardInterrupt', b'ENOSPC', b'Killed',
                                b'EACCES', b'EROFS', b'EDQUOT', b'ENOMEM')):
        return None
    live = (attempt/'0000.png').is_file()
    if b'Error: THOR exited or timed out before observation' in tail.splitlines():
        if not live:
            return attempt, 'THOR startup failed'
        return attempt, 'THOR observation lost'
    if not live:
        return None
    marker = attempt/'decision-failure.json'
    if marker.is_file():
        failure = read(marker)
        if failure.get('type') == 'decision_failed' and failure.get('index') == int(attempt.name.split('-')[3]):
            return attempt, 'Agent decision failed'
    return None


def commit_failure(out, progress, cfg, tasks, attempt, i, logs, reason):
    position, group, seed = cursor(out, cfg, tasks, progress=progress)
    check(position == i, 'Cursor changed during retry')
    failure = dict(index=i, game=tasks[i]['game'], success=False, reason=reason, logs=logs)
    save(attempt/'failure.json', failure)
    checkpoint_hash = None
    if cfg['FROZEN_EVAL']=='false':
        # Keep the last committed harness byte-for-byte. Never promote a
        # partially edited box or depend on the mutable rolling checkpoint.
        previous = seed.read_bytes() if seed.exists() else b'{"TASK":{"files":{}},"CTA":{"files":{}}}'
        save(attempt/'updated.json', previous)
        save(group/'harness.json', previous)
        checkpoint_hash = digest(attempt/'updated.json')
    save(progress/'state.json', dict(next=i+1, attempt=attempt.name, game=tasks[i]['game'],
                                     checkpointHash=checkpoint_hash, failure=failure))


def episode_log(out, index):
    log = out/f'episode-{index}.log'
    retry = 0
    while log.exists():
        retry += 1
        log = out/f'episode-{index}_retry_{retry}.log'
    return log


@contextmanager
def live_console(tmp, out, cfg, pending):
    # Keep the simulator writing directly to its original log. A slow SDK
    # cannot backpressure the simulator or hold its checkpoint/UID locks.
    proc = None
    control = tmp/'console.jsonl'
    project = cfg.get('SWANLAB_PROJECT') or 'embodyrsi'
    if pending and cfg['SWANLAB_MODE']=='online' and (tmp/'src/live.py').is_file():
        # Reserve the ID locally even when the optional SDK cannot start.
        cloud = out/'metrics'/cfg['MODE']/'cloud.json'
        if not cloud.exists():
            cloud.parent.mkdir(parents=True,exist_ok=True)
            save(cloud, dict(id=os.environ['EMBODY_SWAN_ID'],project=project,sent={}))
        check(read(cloud)['project']==project,'SwanLab project changed')
        control.touch(mode=0o600)
        try:
            with (out/'swanlab-relay.log').open('ab') as log:
                proc=subprocess.Popen(['/opt/swan/bin/python','-Bu','src/live.py',str(out),
                    cfg['MODE'],project,str(control),str(os.getpid())],
                    cwd=tmp,stdout=log,stderr=subprocess.STDOUT)
        except OSError as exc:
            print('SwanLab relay unavailable, using task-level sync:',exc,flush=True)

    def send(kind, value=''):
        if proc is None or proc.poll() is not None:
            return False
        try:
            with control.open('ab') as f:
                f.write((json.dumps([kind,value])+'\n').encode())
            return True
        except OSError as exc:
            print('SwanLab relay stopped:',exc,flush=True)
            proc.terminate()
            return False

    try:
        yield send
    finally:
        if proc is not None:
            send('stop')
            try:
                proc.wait(timeout=60)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
            if proc.returncode:
                print('SwanLab live relay failed. Local logs retained. See swanlab-relay.log',flush=True)


def run(out, dry, guard, thor_fix=False, context_fix=False, skill_read=False, resume=False, resilience_fix=False):
    meta=read(out/'config.json')
    cfg=meta['settings']
    for rel,sha in meta['hashes'].items():
        check(digest(out/rel)==sha,'Snapshot changed: '+rel)
    tasks=read(out/'tasks.json')
    i,group,seed=cursor(out,cfg,tasks)
    unseen = None
    pending = i < len(tasks)
    if 'valid_unseen/tasks.json' in meta['hashes']:
        check(cfg['SPLIT'] == 'train', 'Unexpected post-training evaluation')
        check((Path(os.environ['ALFWORLD_DATA'])/'json_2.1.1/valid_unseen').is_dir(), 'Missing valid_unseen')
        unseen_tasks = read(out/'valid_unseen/tasks.json')
        unseen_cfg = dict(cfg, SPLIT='valid_unseen', FROZEN_EVAL='true')
        next_test, _, _ = cursor(out, unseen_cfg, unseen_tasks, progress=out/'valid_unseen')
        check(not next_test or i == len(tasks), 'Evaluation started before training completed')
        unseen = (unseen_cfg, unseen_tasks, next_test)
        print('valid_unseen next index', next_test, 'of', len(unseen_tasks), 'frozen=true', flush=True)
        pending = pending or next_test < len(unseen_tasks)
    if resilience_fix:
        # Old experiments pin the launcher as well as the agent code. Only
        # overlay the reviewed files in the temporary execution directory.
        original = {
            'world.py':'af2571c4b0bf817aad662d1a0d253140c3d4c12227659a98e45d90c0c1448f8a',
            'agents.ts':'de8a24067f0dbdbaa9a5819e552567abae9373c71f449f015f5a6ef79ba0be6c',
            'protocol.ts':'7a31a552728d3ccfca706ba3c56629d687754cbe53ca4a5c1a21c14e24aa0c37',
            'main.ts':'37238a1e961af2b78ffba4327ed899eb9323fcc3b1c1d057bd206e4b29fe1812',
        }
        check(digest(out/'runner/run_cci.py') in {
            '2d39343026b6f9fbe3c0f7fcf218dc75cba20b1fe2cba382cca5fbbc09e73914',
            'd7d90fe4a4c0fc227f8321b50401589245d40411fb1a8de7c1112a906474b1fc'},
            'Incompatible resilience runner')
        for name, sha in original.items():
            check(digest(out/'runner/code/src'/name)==sha, 'Incompatible resilience snapshot: '+name)
        files = {name:digest(ROOT/'code/src'/name) for name in (*original,'reviews.ts','evolution.ts')}
        patch = dict(runner=digest(Path(__file__)), files=files)
        print('Resilience recovery override', patch, flush=True)
    if context_fix:
        # Permit only known snapshots. Never modify the archived runner or harness.
        versions = {
            'e37cac80320aa7a7d958f4634c30713c685eb2bfc84ea2bc06710c252e406f6f':
                '2de6ce29f50d37e4919e3be6606dcd07899ac0112c17794c02ba8484167796ee',
            'e228615db1aebc9255d4db210faaabe15b6882032bd49dcb0c822c844023fe40':
                '1638602f32167ae89859e13e34a280fda04daac6810ad70be890bad396cb24a4',
        }
        src = out/'runner/code/src'
        check(versions.get(digest(out/'runner/run_cci.py')) == digest(src/'oracle_adapter.py')
              and digest(src/'actions.ts') == '4ce35ec4f3709aca5e9cf0a82770d5261adb3198417ab70208acd89366642ee1'
              and digest(src/'completions.ts') == 'ff53d043ec134d0723dc2bf509fc30ea8412e1952e622dd820bc2eec91ad5ff7'
              and not (src/'context.ts').exists(), 'Incompatible context recovery snapshot')
        files = {name:digest(ROOT/'code/src'/name)
                 for name in ('oracle_adapter.py','completions.ts','context.ts','actions.ts')}
        patch = dict(runner=digest(Path(__file__)), files=files)
        if skill_read:
            originals = {
                'code/src/agents.ts':'a789023ac839c3e066ae11df2f9a51c8a116de6a19abd11faeb794bd7c8a48b0',
                'prompts/task/system.md':'9e527c29549e36566e5b19157ac258139a00c8bf338a1416f5cb2a8b3e5a4aaf',
                'prompts/cta/system.md':'f54eb02a349c3e2c9b95790352b433ec0f3e5c654b1f85de8596e310c0949da9',
            }
            for path, sha in originals.items():
                check(digest(out/'runner'/path)==sha, 'Incompatible skill prompt snapshot: '+path)
            for name in ('agents.ts','reviews.ts','evolution.ts'):
                files[name]=digest(ROOT/'code/src'/name)
            patch['prompts']={path:digest(ROOT/path) for path in originals if path.startswith('prompts/')}
        print('Context and THOR recovery override', patch, flush=True)
    if thor_fix:
        # Opt in only for the pre-fix snapshot. Keep config and runner immutable.
        adapter = Path('code/src/oracle_adapter.py')
        check(cfg['FROZEN_EVAL']=='true' and
              digest(out/'runner/run_cci.py')=='e37cac80320aa7a7d958f4634c30713c685eb2bfc84ea2bc06710c252e406f6f' and
              digest(out/'runner'/adapter)=='2de6ce29f50d37e4919e3be6606dcd07899ac0112c17794c02ba8484167796ee',
              'Incompatible THOR recovery snapshot')
        patch = dict(runner=digest(Path(__file__)), adapter=digest(ROOT/adapter))
        print('THOR recovery override', patch, flush=True)
    print(out.name, 'next index', i,'of',len(tasks),'mode',cfg['MODE'],'split',cfg['SPLIT'],flush=True)
    if seed.exists():
        h=read(seed)
        check('TASK' in h and (cfg['MODE'] not in DUAL_MODES or 'CTA' in h),'Incomplete checkpoint')
    original = cfg['EXPERIMENT']
    suffix = re.fullmatch(re.escape(original) + r'_retry_([1-9]\d*)', out.name)
    check(out.name == original or (meta.get('numbered_retries') and suffix), 'Experiment directory name changed')
    check((Path(os.environ['ALFWORLD_DATA'])/'json_2.1.1'/cfg['SPLIT']).is_dir(),'Missing dataset')
    if dry: return
    key=ROOT/'.secrets/swanlab.key'
    cloud=out/'metrics'/cfg['MODE']/'cloud.json'
    if cfg['SWANLAB_MODE']=='online':
        check(key.is_file() and key.stat().st_size,'Missing SwanLab key')
        if cloud.exists(): check(read(cloud)['id']==meta['swan_id'],'SwanLab Run ID changed')
        elif i: raise SystemExit('Missing previous cloud.json')
    if resume and meta.get('numbered_retries') and pending:
        count = int(suffix[1]) + 1 if suffix else 1
        target = out.with_name(f'{original}_retry_{count}')
        check(not os.path.lexists(target), 'Retry directory already exists: ' + str(target))
        # Move the locked run as one unit. The saved configuration retains its original ID.
        out.rename(target)
        group = target/group.relative_to(out)
        seed = target/seed.relative_to(out)
        out = target
        print('output=' + str(out), flush=True)
    cfg['EXPERIMENT'] = out.name
    checkpoint=group/'harness.json'
    if seed.exists(): save(checkpoint,seed.read_bytes())
    elif checkpoint.exists(): checkpoint.rename(group/('uncommitted-'+uuid.uuid4().hex+'.json'))
    with tempfile.TemporaryDirectory(prefix='embody-job-') as temp:
        tmp=Path(temp)
        shutil.copytree(out/'runner/code/src',tmp/'src')
        shutil.copytree(out/'runner/prompts',tmp/'prompts')
        if context_fix or resilience_fix:
            for path, sha in patch.get('prompts',{}).items():
                shutil.copyfile(ROOT/path, tmp/path)
                check(digest(tmp/path)==sha, 'Skill prompt changed during copy')
            for name, sha in files.items():
                target = tmp/'src'/name
                shutil.copyfile(ROOT/'code/src'/name, target)
                check(digest(target)==sha, 'Recovery patch changed during copy')
            kind = 'resilience' if resilience_fix else 'context'
            save(out/f'{kind}-fix-{i}-{uuid.uuid4().hex[:8]}.json', dict(start=i, **patch))
        if thor_fix:
            target = tmp/'src/oracle_adapter.py'
            shutil.copyfile(ROOT/adapter, target)
            check(digest(target)==patch['adapter'], 'THOR patch changed during copy')
            save(out/f'thor-fix-{i}-{uuid.uuid4().hex[:8]}.json', dict(start=i, **patch))
        for f in ['package.json','node_modules']: (tmp/f).symlink_to('/app/'+f)
        (tmp/'runs').symlink_to(out.parent)
        shutil.copyfile(ROOT/'.env',tmp/'.env')
        for k in ('HOST_UID','HOST_GID','EMBODY_ATTEMPT','EMBODY_UNSEEN_MANIFEST'): os.environ.pop(k,None)
        # Explicit legacy overlays still use the archived text review contract.
        os.environ.update(EMBODY_LEGACY_REVIEW='1' if resilience_fix or skill_read else '0')
        os.environ.update(HOME=temp,TMPDIR=temp,
            EMBODY_CONFIG=str(tmp/'settings.json'),EMBODY_SWAN_KEY=str(key),EMBODY_SWAN_ID=meta['swan_id'])
        if pending:
            slot,display=allocate(tmp,['TASK','CTA'] if cfg['MODE'] in DUAL_MODES else ['TASK'])
        # The Docker coordinator needs root for the private agent boxes.
        # Give the host user live access to logs without walking old trajectories.
        owner = os.environ.get('EMBODY_DOCKER_OWNER')
        if owner:
            uid, gid = map(int, owner.split(':'))
            for folder in [out] + ([out/'valid_unseen'] if unseen else []):
                os.chown(folder, uid, gid, follow_symlinks=False)

        def note(text):
            send('note',text)
            print(text,flush=True)
            with (out/'status.log').open('a') as log:
                if owner: os.fchown(log.fileno(), uid, gid)
                print(text,file=log)
        started=False
        def run_split(settings, tasks, i, progress):
            nonlocal started
            cfg = dict(settings, EXPERIMENT=out.name)
            phase = cfg['SPLIT']
            os.environ['EMBODY_EVAL_MANIFEST'] = str(progress/'tasks.json')
            os.environ['EMBODY_PROGRESS_FILE'] = str(progress/'state.json')
            note(f'[{phase}] next={i}/{len(tasks)} frozen={cfg["FROZEN_EVAL"]}')
            failures = []
            consecutive = 0
            while i<len(tasks):
                pattern = f"run-{cfg['MODE']}-{cfg['SPLIT']}-{i}-*"
                before = set(group.glob(pattern))
                # Only rotate after the last attempt's log and status are complete.
                if started:
                    send('commit')
                started=True
                log = episode_log(progress, i)
                note(f'[{phase}] [{i+1}/{len(tasks)}] START {i} {log.name}')
                with log.open('xb') as stream:
                    if owner: os.fchown(stream.fileno(), uid, gid)
                    live=send('file',str(log.relative_to(out)))
                    # The relay owns the online SDK. Node still publishes the
                    # original local dashboard and attempt counters per task.
                    save(tmp/'settings.json',dict(cfg,START=str(i),
                         SWANLAB_MODE='local' if live else cfg['SWANLAB_MODE']))
                    rc=subprocess.call(['xvfb-run','-n',str(display),'-s','-screen 0 1024x768x24 +extension GLX',
                        'node','--experimental-strip-types','src/main.ts','run'],cwd=tmp,
                        pass_fds=(slot.fileno(),guard.fileno()),stdout=stream,stderr=subprocess.STDOUT)
                position = read(progress/'state.json')['next']
                if position == i+1 and rc:
                    # Progress was committed before a cleanup error. Validate it,
                    # never execute this task again or ignore an explicit signal.
                    cursor(out, cfg, tasks, progress=progress)
                    if rc == 1:
                        note(f'[{phase}] WARNING {i} post-commit exit, see {log.name}')
                        rc = 0
                if rc or position != i+1:
                    failed = isolated_failure(rc, log, set(group.glob(pattern)) - before, position==i)
                    if failed is not None:
                        attempt, reason = failed
                        failures.append(log.name)
                        if len(failures) == 1:
                            note(f'[{phase}] RETRY {i} {reason}, see {log.name}')
                            continue
                        if reason == 'THOR startup failed':
                            note(f'[{phase}] STOP {i} THOR failed before first observation, see {log.name}')
                            raise SystemExit(rc)
                        consecutive += 1
                        if consecutive < 3:
                            commit_failure(out, progress, cfg, tasks, attempt, i, failures, reason)
                            note(f'[{phase}] FAILED {i} {reason}, retained checkpoint, see {log.name}')
                            failures = []
                            i += 1
                            continue
                        note(f'[{phase}] Repeated failures across 3 tasks; preserving current cursor')
                    note(f'[{phase}] STOP {i} exit={rc} see {log.name}')
                    raise SystemExit(rc if rc>0 else 1)
                failures = []
                consecutive = 0
                note(f'[{phase}] END {i}')
                i+=1
            note(f'[{phase}] COMPLETE tasks={i}')

        with live_console(tmp,out,cfg,pending) as send:
            if i < len(tasks):
                run_split(cfg, tasks, i, out)
            if unseen:
                # Reconstruct the last committed training harness, including after a crash.
                end, _, final_seed = cursor(out, cfg, tasks)
                check(end == len(tasks), 'Incomplete training cursor')
                if cfg['MODE'] != 'fixed':
                    check(final_seed.is_file(), 'Missing final training harness')
                    save(checkpoint, final_seed.read_bytes())
                run_split(*unseen, out/'valid_unseen')
            send('note',f'Completed {out.name}, finalizing metrics')
        # Also repair a final upload interrupted after the last task commit.
        if cfg['SWANLAB_MODE'] in ('online','local'):
            try:
                subprocess.run(['/opt/swan/bin/python','src/metrics.py',str(out),cfg['MODE'],
                    cfg['SWANLAB_PROJECT'] or 'embodyrsi',cfg['SWANLAB_MODE']],cwd=tmp,check=True)
            except (subprocess.CalledProcessError, OSError) as exc:
                note(f'WARNING metrics sync pending: {exc}. Resume this run to retry upload.')

        note(f'FINISHED tasks={len(tasks)}' + (f' valid_unseen={len(unseen_tasks)}' if unseen else ''))

def main():
    os.umask(0o077)
    parser=argparse.ArgumentParser()
    parser.add_argument('action',choices=['start','resume'])
    parser.add_argument('name')
    parser.add_argument('args',nargs='*')
    parser.add_argument('--dry-run',action='store_true')
    parser.add_argument('--adopt-current',action='store_true',help='Use current code/config for a stopped legacy run')
    fixes=parser.add_mutually_exclusive_group()
    fixes.add_argument('--resilience-fix', action='store_true',
                       help='Use bounded decision retries with a compatible pre-fix snapshot')
    fixes.add_argument('--context-fix', action='store_true',
                       help='Resume compatible snapshots with context and THOR fixes')
    fixes.add_argument('--thor-fix', action='store_true',
                        help='Resume a compatible frozen snapshot with the THOR recovery patch')
    parser.add_argument('--skill-read', action='store_true',
                        help='Also load the mandatory skill reading prompts for a --context-fix resume')
    a=parser.parse_args()
    check(not a.skill_read or a.context_fix, '--skill-read requires --context-fix')
    check(re.fullmatch('[a-zA-Z0-9_-]+',a.name),'Use the run directory name only')
    out=ROOT/'runs'/a.name
    check(out.is_dir() and not out.is_symlink(),'Unknown run')
    check((ROOT/'.env').is_file(),'Missing project .env')
    if a.thor_fix or a.context_fix or a.resilience_fix:
        check(a.action=='resume' and (out/'config.json').is_file() and not a.adopt_current,
              'Recovery override requires a saved run')
    guard=lock(out/'.run.lock')
    check(guard,'This experiment already has a runner')
    if a.action=='resume' and (out/'config.json').exists():
        # Use the original coordinator even if the checkout was updated.
        saved=out/'runner/run_cci.py'
        metadata = read(out/'config.json')
        check(digest(saved)==metadata['hashes']['runner/run_cci.py'],'Saved runner changed')
        if a.thor_fix or a.context_fix or a.resilience_fix:
            return run(out, a.dry_run, guard, thor_fix=a.thor_fix, context_fix=a.context_fix, skill_read=a.skill_read,
                       resilience_fix=a.resilience_fix, resume=a.resilience_fix)
        if Path(__file__).resolve()!=saved.resolve():
            import runpy
            saved_run = runpy.run_path(str(saved))['run']
            if metadata.get('numbered_retries'):
                saved_run(out, a.dry_run, guard, resume=True)
            else:
                saved_run(out, a.dry_run, guard)
            return
    if a.action=='start':
        mode,split,frozen,src=a.args
        check(not (out/'config.json').exists(),'Already initialized')
        prepare(out,Path(src),mode,split,frozen=='true',False,False)
    elif not (out/'config.json').exists():
        check(a.adopt_current,'Legacy run: preview with --adopt-current --dry-run after stopping its old runner')
        check(not (out/'state.json').exists(),'Incomplete snapshot, inspect before retrying')
        check(not any(a.name.encode() in p.read_bytes() for p in Path('/tmp').glob('embody-eval.*/.env')),'Legacy runner may still be active')
        m=re.match(r'(train|valid|test)_\d+T\d+Z_(full|evolving|fixed|solo)_',a.name)
        check(m,'Unknown legacy name')
        phase,mode=m.groups()
        split={'train':'train','valid':'valid_seen','test':'valid_unseen'}[phase]
        prepare(out,ROOT,mode,split,phase!='train' or mode in ('fixed','solo'),True,a.dry_run)
        if a.dry_run: return
    run(out,a.dry_run,guard)

if __name__=='__main__': main()
