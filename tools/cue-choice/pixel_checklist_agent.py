"""Offline browser practice, then PNG observation and coordinate-only AppKit taps."""
import argparse
import asyncio
import base64
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile

from checklist_agent import Preview, STEPS, sections, draft, train
from reflexloop_pixels import PixelChecklist, VisionWorker


async def build(directory):
    src=Path(__file__).resolve().parent/"macos"
    app, ocr = directory/"app", directory/"ocr"
    for out, args in ((app,["-parse-as-library",str(src/"ChecklistPreview.swift")]),
                      (ocr,["-O",str(src/"local-ocr.swift")])):
        await asyncio.to_thread(subprocess.run,["/usr/bin/swiftc",*args,"-o",str(out)],check=True)
    return app,ocr


async def operate(skill, i, record, capture, tap, recognize, retry, *, interrupt=None):
    # No access to the app, controls, table inputs or post-run audit.
    adapter=PixelChecklist(record=record, overview="Preview", capture=capture, tap=tap,
                           recognize=recognize, retry=retry)
    questions, grants, observed=[],[],[]

    class Recorder:
        async def read(self):
            raw=await adapter.read()
            if not observed or observed[-1]["revision"]!=raw["revision"]:
                observed.append(raw)
            return raw

        async def press(self,revision,kind,title,deadline):
            return await adapter.press(revision,kind,title,deadline)

    async def authorize(key,goal,steps):
        return key==record and goal=="Prepare a delivery quote" and dict(steps)==STEPS

    async def choose(view):
        # Scripted only at branches. No upcoming answers are sent to the adapter.
        answer=sections(i)[len(view.done)]
        questions.append(answer)
        return answer

    async def permit(view, kind, target):
        grants.append([kind,target])
        if interrupt and target=="Carrier":
            await interrupt()
        if kind=="open":
            return target in view.available
        flag=view.columns.index("Eligible")+1
        return any(r[0]==target and r[flag]=="true" for r in view.rows)

    async def verify(view):
        return len(view.done)==len(STEPS) and not view.available

    result=await skill.run(Recorder(), record=record, authorize=authorize,choose_section=choose,
                           permit=permit,verify=verify,within_ms=60000)
    return dict(**result, observed=observed, teacher=questions, grants=grants,
                scans=adapter.scans,retries=adapter.retries,cache_hits=adapter.hits)


async def ticket(app, skill, i, recognize, retry, *, fault=None, capture_dir=None):
    record=f"Desktop-{i+1}"
    p=await asyncio.create_subprocess_exec(str(app),"--pixels",stdin=asyncio.subprocess.PIPE,
                                           stdout=asyncio.subprocess.PIPE,limit=12*1024**2)
    host=Preview(p)
    log,taps=[],[]

    async def capture():
        result=await host.request("image")
        if set(result)!={"revision","png"}:
            raise RuntimeError("unexpected image reply")
        rev,png=result["revision"],base64.b64decode(result["png"],validate=True)
        digest=hashlib.sha256(png).hexdigest()
        if capture_dir:
            dest=capture_dir/f"{record}-{rev:02}-{digest[:12]}.png"
            if not dest.exists():
                dest.write_bytes(png)
        log.append(dict(revision=rev,sha256=digest))
        return rev,png

    async def tap(revision,x,y,deadline):
        ok=(await host.request("tap",revision=revision,x=x,y=y,deadline=deadline))=={"ok":True}
        taps.append(dict(revision=revision,x=x,y=y,accepted=ok))
        return ok

    async def interrupt():
        await host.request("interrupt")

    try:
        if await host.request("load",record=record,sections=draft(i,tie=fault=="tie"))!={"ok":True}:
            raise RuntimeError("preview unavailable")
        result=await operate(skill,i,record,capture,tap,recognize,retry,
                             interrupt=interrupt if fault=="interrupt" else None)
        # Irreversible seal. No future action or screenshot can use this audit.
        frames=(await host.request("finish"))["frames"]
        if await host.request("image")!={"ok":False}:
            raise RuntimeError("audit did not seal")
    finally:
        p.stdin.close()
        try:
            await asyncio.wait_for(p.wait(),5)
        except asyncio.TimeoutError:
            p.kill()
            await p.wait()
    result=json.loads(json.dumps(result))
    match=[v==frames[j] for j,v in enumerate(result["observed"])]
    return dict(record=record, captures=log, taps=taps, frames=frames, observed_match=match, **result)


def check(r,i,fault):
    if not all(r["observed_match"]) or not all(t["accepted"] for t in r["taps"]):
        return False
    if fault:
        expected,count=("ambiguous-choice",7) if fault=="tie" else ("view-changed",6)
        return (r["status"]=="inspect" and r["reason"]==expected and len(r["taps"])==count
                and len(r["frames"][-1]["done"])==3 and r["retired"])
    expected=[]
    tables={s["title"]:s for s in draft(i)}
    for key in sections(i):
        table=tables[key]
        flag,score=[table["columns"].index(name)+1 for name in ("Eligible","Score")]
        eligible=[row for row in table["rows"] if row[flag]=="true"]
        best=min if key=="Packaging" else max
        expected.append([key,best(eligible,key=lambda row:int(row[score]))[0]])
    return (r["status"]=="done" and r["frames"][-1]["done"]==expected==r["done"]
            and len(r["taps"])==14 and len(r["observed_match"])==15 and len(r["teacher"])==4)


async def practice(*,fault=None,capture_dir=None):
    if sys.platform!="darwin":
        raise RuntimeError("macOS required")
    if capture_dir:
        capture_dir.mkdir(exist_ok=False)
    with tempfile.TemporaryDirectory() as d:
        app,ocr=await build(Path(d))
        records,skill=await train()
        first,second=VisionWorker(ocr,english=True),VisionWorker(ocr)
        results=[]
        try:
            for i in (4,5):
                issue=fault if i==5 else None
                r=await ticket(app,skill,i,first,second,fault=issue,capture_dir=capture_dir)
                r["passed"]=check(r,i,issue)
                results.append(r)
                if not r["passed"]:
                    break
        finally:
            await first.close()
            await second.close()
    return dict(teacher="offline scripted branches",modelCalls=0,source=records,
                desktop=results,fault=fault,passed=len(results)==2 and all(r["passed"] for r in results))


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--trace",action="store_true")
    parser.add_argument("--capture",type=Path)
    parser.add_argument("--fault",choices=["tie","interrupt"])
    opts=parser.parse_args()
    result=asyncio.run(practice(fault=opts.fault,capture_dir=opts.capture))
    if opts.trace:
        print(json.dumps(result,indent=2,ensure_ascii=False))
    else:
        for r in result["desktop"]:
            print(r["record"],r["status"],r["reason"] or "-",len(r["taps"]),"taps,",
                  sum(r["observed_match"]),"views matched after seal,",r["scans"],"scans,",
                  r["retries"],"retries,",r["cache_hits"],"exact cache hits")
    if not result["passed"]:
        raise SystemExit("offline check failed")
