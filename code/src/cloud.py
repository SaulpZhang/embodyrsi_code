"""One SwanLab run per experiment and mode across short-lived containers."""
from datetime import datetime, timedelta, timezone
from pathlib import Path
import json, fcntl, os
from metrics import points, log_point

def store(path,state):
    temp=path.with_suffix(".tmp")
    temp.write_text(json.dumps(state,indent=2)+"\n")
    temp.replace(path)

def sync(root,mode,project,prepare=False,sdk=None,live=None):
    base=root/"metrics"/mode
    base.mkdir(parents=True,exist_ok=True)
    path=base/"cloud.json"
    with (base/"cloud.lock").open("w") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        if not path.exists():
            stamp=datetime.now(timezone(timedelta(hours=8))).strftime("%Y%m%d%H%M%S")
            state={"id":os.environ.get("EMBODY_SWAN_ID") or stamp+"_"+mode,"project":project,"sent":{}}
            store(path,state)
        state=json.loads(path.read_text())
        if state["project"]!=project: raise ValueError("Use a fresh experiment directory for a different SwanLab project")
        print("SwanLab run",root.name,"id",state["id"])
        if prepare: return
        rows=[] if live else [r for r in points(root,mode) if r["step"]>state["sent"].get(r["phase"],0)]
        # A resumed CCI run can move to a new _retry_N directory without
        # having new points yet. Keep its original identity and step cursors.
        if not live and not rows and (not state["sent"] or state.get("requested_name")==root.name): return
        if sdk is None:
            import swanlab as sdk
            if not sdk.login(api_key=Path(os.environ.get("EMBODY_SWAN_KEY","/run/secrets/swanlab")).read_text().strip(),save=False):
                raise RuntimeError("SwanLab login failed")
        settings=sdk.Settings(probe=dict(hardware=False,runtime=False,requirements=False,git=False,
                          conda=False,monitor=False),terminal=dict(proxy_type="stdout" if live else "none",max_length=4096))
        run=sdk.init(project=project,id=state["id"],experiment_name=root.name,resume="allow",
                     mode="online",public=False,on_online_error="raise",settings=settings,
                     logdir=str(base/"online"),config={"mode":mode,"valid":"valid_seen","test":"valid_unseen (proxy)"})
        try:
            if run.id!=state["id"]: raise RuntimeError("Unexpected SwanLab run ID")
            state["requested_name"]=root.name
            state["display_name"]=run.name
            if run.name!=root.name:
                print(f"SwanLab kept display name {run.name!r}, requested {root.name!r}. Run ID unchanged.")
            if live:
                store(path,state)
                rows=live()
            for r in rows:
                if r["step"]<=state["sent"].get(r["phase"],0): continue
                phase=r["phase"]
                step=r["step"]
                log_point(sdk,r)
                state["sent"][phase]=step
        finally:
            sdk.finish()
        store(path,state)

