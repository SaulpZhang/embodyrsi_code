"""One SwanLab run per experiment and mode across short-lived containers."""
from datetime import datetime, timedelta, timezone
from pathlib import Path
import json, fcntl, os
from metrics import points, log_point

def store(path,state):
    temp=path.with_suffix(".tmp")
    temp.write_text(json.dumps(state,indent=2)+"\n")
    temp.replace(path)

def sync(root,mode,project,prepare=False,sdk=None):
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
        print("SwanLab run",state["id"])
        if prepare: return
        rows=[r for r in points(root,mode) if r["step"]>state["sent"].get(r["phase"],0)]
        if not rows: return
        if sdk is None:
            import swanlab as sdk
            if not sdk.login(api_key=Path(os.environ.get("EMBODY_SWAN_KEY","/run/secrets/swanlab")).read_text().strip(),save=False):
                raise RuntimeError("SwanLab login failed")
        settings=sdk.Settings(probe=dict(hardware=False,runtime=False,requirements=False,git=False,
                          conda=False,monitor=False),terminal=dict(proxy_type="none"))
        run=sdk.init(project=project,id=state["id"],experiment_name=state["id"],resume="allow",
                     mode="online",public=False,on_online_error="raise",settings=settings,
                     logdir=str(base/"online"),config={"mode":mode,"valid":"valid_seen","test":"valid_unseen (proxy)"})
        try:
            if run.id!=state["id"]: raise RuntimeError("Unexpected SwanLab run ID")
            for r in rows:
                phase=r["phase"]
                step=r["step"]
                log_point(sdk,r)
                state["sent"][phase]=step
        finally:
            sdk.finish()
        store(path,state)

