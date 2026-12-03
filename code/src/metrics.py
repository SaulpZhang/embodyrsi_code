"""Build a reproducible local SwanLab dashboard from all started task attempts."""
from pathlib import Path
from collections import defaultdict
import json, os, sys, tempfile, shutil, fcntl

PHASE = {"train":"train", "valid_seen":"valid", "valid_unseen":"test"}

def points(root, mode):
    group = root / ("full" if mode == "solo" else mode)
    counts, wins = defaultdict(int), defaultdict(int)
    # One directory per attempt. The marker is immutable even when events are appended.
    def first_file(d):
        return next((d/name for name in ("attempt.json","events.jsonl") if (d/name).is_file()),d)
    dirs=(d for d in group.glob("run-"+mode+"-*") if d.is_dir() and not d.is_symlink())
    for d in sorted(dirs,key=lambda d:(first_file(d).stat().st_mtime_ns,d.name)):
        parts=d.name.split("-",4)
        if len(parts)<4 or parts[2] not in PHASE or not parts[3].isdigit(): continue
        split,index=parts[2],int(parts[3])
        game=None
        won=False
        events=d/"events.jsonl"
        if events.is_file():
            with events.open("rb") as stream:
                for line in stream:
                    try: row=json.loads(line)
                    except (ValueError,UnicodeError): continue
                    if not isinstance(row,dict): continue
                    if "game" in row: game=row["game"]
                    # A verified environment win survives an interrupted reflection.
                    if ("game" in row or "after" in row) and row.get("won") is True:
                        won=True
        counts[split]+=1
        wins[split]+=int(won)
        n=counts[split]
        yield dict(split=split, phase=PHASE[split], index=index, game=game,
                   step=n, metrics={"successes":wins[split], "success_rate":wins[split]/n})

def log_point(sdk,item):
    phase=item["phase"]
    sdk.log({phase+"/"+key:value for key,value in item["metrics"].items()},step=item["step"])

def publish(root,mode,project):
    import swanlab
    base=root/"metrics"/mode
    base.mkdir(parents=True,exist_ok=True)
    with (base/"lock").open("w") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        data=list(points(root,mode))
        if not data: return
        stage=Path(tempfile.mkdtemp(prefix="snapshot-",dir=base))
        current=base/"current"
        previous=current.resolve() if current.is_symlink() else None
        (stage/"episodes.jsonl").write_text("".join(json.dumps(p)+"\n" for p in data))
        for phase in ("train","valid","test"):
            subset=[p for p in data if p["phase"]==phase]
            if not subset: continue
            split=subset[0]["split"]
            swanlab.init(project=project,mode="local",experiment_name=f"{root.name}-{mode}-{phase}-{split}",
                         logdir=str(stage/"swanlog"),settings=swanlab.Settings(
                            probe=dict(hardware=False,runtime=False,requirements=False,git=False,conda=False,monitor=False),
                            terminal=dict(proxy_type="none")),config={"mode":mode,"phase":phase,"source_split":split,
                         "proxy_test":phase=="test","denominator":"all started attempts"})
            try:
                for item in subset:
                    log_point(swanlab,item)
            finally:
                swanlab.finish()
        link=base/("link-"+stage.name)
        link.symlink_to(stage.name)
        link.replace(current)
        if previous and previous.parent==base.resolve() and previous.name.startswith("snapshot-") and previous!=stage.resolve():
            shutil.rmtree(previous)
        print("SwanLab",len(data),"started attempts",current)

if __name__=="__main__":
    args=Path(sys.argv[1]).resolve(),sys.argv[2],sys.argv[3]
    # The controller already parsed .env. Prevent the SDK from parsing it a second time.
    os.chdir("/tmp")
    target=sys.argv[4] if len(sys.argv)>4 else "local"
    if target!="prepare": publish(*args)
    if target in ("online","prepare"):
        from cloud import sync
        sync(*args,prepare=target=="prepare")
