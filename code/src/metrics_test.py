from contextlib import chdir
import json, tempfile, os
from pathlib import Path
from metrics import publish,points
with tempfile.TemporaryDirectory() as tmp, chdir(tmp):
    root=Path(tmp)/"train_full_20261210T131958Z"
    def add(split,index,game,won,mode="full"):
        d=root/"full"/f"run-{mode}-{split}-{index}"
        d.mkdir(parents=True)
        marker=d/"attempt.json"
        marker.write_text("{}")
        os.utime(marker,(1700000000+index,1700000000+index))
        rows=[dict(split=split,mode=mode,index=index,task="fixture",cta="fixture")]
        if won is not None:
            rows.extend([dict(after="1.png",success=True,dialogue=[{"advice":"change"}],correctionCandidate=True),
                         dict(game=game,steps=1,calls=3,tokens=100,won=won)])
        (d/"events.jsonl").write_text("".join(json.dumps(r)+"\n" for r in rows))
    add("train",0,"a",True)
    add("train",1,"b",False)
    add("train",2,"b",True)
    add("train",3,"incomplete",None)
    (root/"full/run-full-train-3/events.jsonl").open("ab").write(b'{"broken":')
    early=root/"full/run-full-train-3-retry"
    early.mkdir()
    (early/"attempt.json").write_text("{}")
    os.utime(early/"attempt.json",(1700000003.5,1700000003.5))
    add("valid_seen",0,"a",False)
    add("valid_unseen",0,"a",True)
    add("valid_seen",1,"solo",True,"solo")
    assert len(list(points(root,"solo")))==1
    import swanlab
    from unittest.mock import patch
    for i in range(2):
        with patch.dict(os.environ, EMBODY_SWAN_ID="stable_id"), patch.object(swanlab,"init",wraps=swanlab.init) as init:
            publish(root,"full","EmbodyRSI")
            assert init.call_args.kwargs["experiment_name"]==root.name
        folder=root/"metrics/full/current"
        rows=[json.loads(x) for x in (folder/"episodes.jsonl").read_text().splitlines()]
        assert {k:[p["metrics"]["success_rate"] for p in rows if p["phase"]==k] for k in ["train","valid","test"]}=={"train":[1,0.5,2/3,0.5,0.4],"valid":[0],"test":[1]}
        assert all(set(p["metrics"])=={"successes","success_rate"} for p in rows)
        assert {phase:[(p["step"],p["metrics"]["successes"]) for p in rows if p["phase"]==phase]
                for phase in ("train","valid","test")}=={"train":[(1,1),(2,1),(3,2),(4,2),(5,2)],"valid":[(1,0)],"test":[(1,1)]}
        assert len(list((folder/"swanlog").glob("run-*")))==1
    print("PASS local SwanLab, split separation, retries counted individually, interrupted episode, solo isolation, rebuild")

    import re
    from cloud import sync
    from types import SimpleNamespace
    from unittest.mock import Mock
    sdk=Mock()
    sdk.Settings=swanlab.Settings
    ids=[]
    def init(**kw):
        assert kw["project"]=="embodyrsi" and kw["resume"]=="allow"
        assert kw["experiment_name"]==root.name and re.fullmatch(r"[0-9]{14}_full",kw["id"])
        assert swanlab.Settings(run={"id":kw["id"],"resume":"allow"}).run.id==kw["id"]
        ids.append(kw["id"])
        return SimpleNamespace(id=kw["id"],name=kw["experiment_name"])
    sdk.init.side_effect=init
    def push(): sync(root,"full","embodyrsi",sdk=sdk)
    sync(root,"full","embodyrsi",prepare=True)
    push()
    assert sdk.log.call_count==7
    push()
    assert sdk.log.call_count==7
    assert len(ids)==1
    original=root
    for retry in (1,2):
        root=root.rename(original.with_name(f"{original.name}_retry_{retry}"))
        push()
        state=json.loads((root/"metrics/full/cloud.json").read_text())
        assert state["display_name"]==root.name and state["id"]==ids[0]
        assert sdk.log.call_count==7 and len(ids)==retry+1
    add("valid_unseen",1,"second test",False)
    push()
    assert sdk.log.call_count==8 and sdk.log.call_args.kwargs["step"]==2
    assert sdk.log.call_args.args[0]=={"test/successes":1,"test/success_rate":0.5}
    add("train",4,"new",True)
    push()
    assert sdk.log.call_count==9 and len(set(ids))==1
    assert sdk.log.call_args.kwargs["step"]==6
    assert sdk.log.call_args.args[0]["train/success_rate"]==0.5
    assert sdk.log.call_args.args[0]["train/successes"]==3
    calls=sdk.log.call_args_list
    for phase,steps in {"train":[1,2,3,4,5,6],"valid":[1],"test":[1,2]}.items():
        group=[c for c in calls if phase+"/successes" in c.args[0]]
        assert [c.kwargs["step"] for c in group]==steps
        assert all(set(c.args[0])=={phase+"/successes",phase+"/success_rate"} for c in group)
    print("PASS six metrics only, per-phase task count on x axis")
    print("PASS SwanLab online settings, run ID reuse, split counters and incremental upload (mock transport)")

    from live import follow, redactor
    from io import BytesIO
    key=Path("test.key")
    key.write_text("fake-swan-key")
    env=Path("fixture.env")
    env.write_text("MODEL_API_KEY=fake-model-key\n")
    clean=redactor(key,env)
    (root/"episode.log").write_bytes(b"fake-swan-key fake-model-key\nBearer fake-token")
    control=BytesIO(b'["note","START"]\n["file","episode.log"]\n["commit",""]\n["stop",""]\n')
    lines=[]
    def stream():
        more=follow(control,root,clean,os.getppid(),lambda line,flush:lines.append(line))
        assert more==(len(lines)==3 and not stream.called)
        stream.called=True
        return list(points(root,"full"))
    stream.called=False
    sdk.init.side_effect=lambda **kw: SimpleNamespace(id=kw["id"],name=original.name)
    for _ in range(2):
        sync(root,"full","embodyrsi",sdk=sdk,live=stream)
    assert lines==["START","[REDACTED] [REDACTED]","Bearer [REDACTED]"]
    state=json.loads((root/"metrics/full/cloud.json").read_text())
    assert state["requested_name"]==root.name and state["display_name"]==original.name
    assert state["id"]==ids[0] and sdk.log.call_count==9
    add("train",5,"next",True)
    sync(root,"full","embodyrsi",sdk=sdk,live=lambda:list(points(root,"full")))
    push()
    assert sdk.log.call_count==10 and sdk.log.call_args.kwargs["step"]==7
    print("PASS live terminal redaction, resumed display name, no duplicate metrics after final sync")
