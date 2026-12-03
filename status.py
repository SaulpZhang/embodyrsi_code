"""Summarize a batch without loading private sessions or API configuration."""
import collections, json, sys
from pathlib import Path
base=Path(__file__).resolve().parent/"runs"/sys.argv[1]
counts=collections.Counter()
for file in sorted((base/"full").glob("run-*/events.jsonl"),key=lambda f:f.stat().st_mtime):
    rows=[]
    for line in file.read_text().splitlines():
        try: rows.append(json.loads(line))
        except json.JSONDecodeError: break
    if not rows: continue
    steps=[r for r in rows if "after" in r]
    summary=next((r for r in rows if "steps" in r and "calls" in r),None)
    if summary:
        counts["finished"]+=1
        counts["won"]+=int(summary["won"])
    counts["steps"]+=len(steps)
    counts["reviewed"]+=sum(bool(r["dialogue"]) for r in steps)
    counts["changed"]+=sum(bool(r["correctionCandidate"]) for r in steps)
    counts["failed_actions"]+=sum(not r["success"] for r in steps)
    counts["tool_errors"]+=sum(r.get("error") is True for r in rows)
    counts["compactions"]+=sum(r.get("type")=="compaction_end" for r in rows)
    print(rows[0]["index"],"steps",len(steps),"won",summary and summary["won"],
          "recent",[r["action"] for r in steps[-5:]],"last phase",next((r["phase"] for r in reversed(rows) if "phase" in r),None))
print(dict(counts))
if (base/"status.log").exists(): print((base/"status.log").read_text().splitlines()[-3:])

