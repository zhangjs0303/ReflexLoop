"""Desktop-only checklist practice. Offline teacher, no browser, no global input."""
import argparse
import asyncio
import base64
import hashlib
import json
from pathlib import Path
import sys
import tempfile

from checklist_fixture import CASES, NAMES, STEPS, Preview, build, draft, sections
from reflexloop_pixels import PixelChecklist, VisionWorker
from reflexloop_practice import DesktopPractice

GOAL = "Prepare a delivery quote"


def practice_draft(i, tie=False):
    if i >= 4:
        return draft(i, tie=tie)
    # Same numeric tables and position changes as the first four Chromium
    # records. Shorter button captions fit the private native receipt area.
    scores, flags, _, _ = CASES[i]
    tables=[]
    for label in NAMES:
        source = label if label in ("Packaging","Carrier") else "Route"
        offset = ("Carrier","Packaging","Route").index(source)
        rows=[]
        for j,(n,flag) in enumerate(zip(scores,flags,strict=True)):
            number = (20-n if source=="Packaging" else n) + 10*(offset+NAMES.index(label))
            rows.append([f"{label} {i+1}.{j+1}", str(number), str(bool(flag)).lower()])
        tables.append(dict(title=label,columns=["Score","Eligible"],rows=rows[offset:]+rows[:offset]))
    return tables


def _expected(i,tables):
    # Independent of inferred rules and OCR. Read only after input is sealed.
    reference=[]
    for name in sections(i):
        t=next(t for t in tables if t["title"]==name)
        col,flag=[1+t["columns"].index(k) for k in ("Score","Eligible")]
        pick=min if name=="Packaging" else max
        pool=[r for r in t["rows"] if r[flag]=="true"]
        n=pick(int(r[col]) for r in pool)
        matches=[r[0] for r in pool if int(r[col])==n]
        if len(matches)!=1:
            return None
        reference.append([name,matches[0]])
    return reference


class Demo:
    def __init__(self):
        self.memory=DesktopPractice(goal=GOAL,steps=STEPS,authority=lambda:"local-demo",
                                    review=self.review,reversible_draft=True)

    async def seal(self):
        if self.frames is None:
            self.frames=(await self.host.request("finish"))["frames"]
            if await self.host.request("image")!={"ok":False}:
                raise RuntimeError("unsealed host")
        return self.frames

    async def review(self, final, tables):
        frames=await self.seal()
        return (self.observed==frames and len(tables)==len(STEPS)
                and frames[-1]["done"]==_expected(self.index,self.tables))

    async def one(self, app, i, recognize, retry, *, fault=None, capture_dir=None):
        self.index=i
        record=f"Desktop-{i+1}"
        self.tables=practice_draft(i,tie=fault=="tie")
        self.frames=None
        observed=self.observed=[]
        taps,questions,shots=[],[],[]
        process=await asyncio.create_subprocess_exec(str(app),"--pixels",stdin=-1,stdout=-1,limit=12*1024**2)
        host=self.host=Preview(process)

        async def capture():
            frame=await host.request("image")
            if set(frame)!={"revision","png"}:
                raise RuntimeError("unexpected native state")
            rev,png=frame["revision"],base64.b64decode(frame["png"],validate=True)
            digest=hashlib.sha256(png).hexdigest()
            if capture_dir:
                path=capture_dir/f"{record}-{rev:02}-{digest[:12]}.png"
                if not path.exists():
                    path.write_bytes(png)
            shots.append(dict(revision=rev,sha256=digest))
            return rev,png

        async def tap(rev,x,y,limit):
            ok=await host.request("tap",revision=rev,x=x,y=y,deadline=limit)=={"ok":True}
            taps.append(dict(revision=rev,x=x,y=y,accepted=ok))
            return ok

        surface=PixelChecklist(record=record,overview="Preview",capture=capture,tap=tap,
                               recognize=recognize,retry=retry,reuse_receipt_titles=True)

        class Recorder:
            async def read(self):
                raw=await surface.read()
                if not observed or observed[-1]["revision"]!=raw["revision"]:
                    observed.append(raw)
                return raw

            async def press(self,*args):
                return await surface.press(*args)

        async def authorize(key,goal,spec):
            return key==record and goal==GOAL and dict(spec)==STEPS

        async def choose_section(view):
            questions.append(["open",view.revision])
            return sections(i)[len(view.done)]

        async def choose_row(view):
            # Scripted teacher sees only this recognized table for a row decision.
            questions.append(["pick",view.revision])
            flag,score=[1+view.columns.index(k) for k in ("Eligible","Score")]
            pool=[r for r in view.rows if r[flag]=="true"]
            best=min if view.active=="Packaging" else max
            return best(pool,key=lambda row:int(row[score]))[0]

        async def permit(view,kind,target):
            if fault=="interrupt" and kind=="open" and target=="Carrier":
                await host.request("interrupt")
            if kind=="open":
                return target in view.available
            flag=view.columns.index("Eligible")+1
            return any(row[0]==target and row[flag]=="true" for row in view.rows)

        async def verify(view):
            return not view.available and len(view.done)==len(STEPS)

        try:
            if await host.request("load",record=record,sections=self.tables)!={"ok":True}:
                raise RuntimeError("native draft unavailable")
            r=await self.memory.run(Recorder(),record=record,authorize=authorize,
                                    choose_section=choose_section,choose_row=choose_row,
                                    permit=permit,verify=verify,within_ms=60000)
            frames=await self.seal()
        finally:
            process.stdin.close()
            try:
                await asyncio.wait_for(process.wait(),5)
            except asyncio.TimeoutError:
                process.kill()
                await process.wait()
        return dict(record=record,**r,taps=taps,questions=questions,frames=frames,observed=observed,
                    captures=shots,retries=surface.retries,scans=surface.scans,titleReuses=surface.title_reuses)


async def practice(*,fault=None,capture_dir=None):
    if sys.platform!="darwin":
        raise RuntimeError("macOS required")
    if capture_dir:
        capture_dir.mkdir(exist_ok=False)
    demo=Demo()
    results=[]
    with tempfile.TemporaryDirectory() as tmp:
        app,ocr=await build(Path(tmp))
        first,second=VisionWorker(ocr,english=True),VisionWorker(ocr)
        try:
            for i in range(6):
                r=await demo.one(app,i,first,second,fault=fault if i==5 else None,capture_dir=capture_dir)
                results.append(r)
                if r["status"]!="done":
                    break
        finally:
            await first.close()
            await second.close()
    ok=len(results)==6 and all(r["status"]=="done" and r["frames"]==r["observed"]
                               and len(r["taps"])==14 for r in results[:5])
    end=results[-1]
    if fault:
        reason,count=("ambiguous-choice",7) if fault=="tie" else ("view-changed",6)
        ok=ok and end["status"]=="inspect" and end["reason"]==reason and len(end["taps"])==count and end["retired"]
    else:
        ok=ok and end["status"]=="done" and len(end["taps"])==14 and end["frames"]==end["observed"]
    return dict(passed=ok,teacher="offline scripted",modelCalls=0,fault=fault,records=results)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--trace",action="store_true")
    parser.add_argument("--fault",choices=("tie","interrupt"))
    parser.add_argument("--capture",type=Path)
    args=parser.parse_args()
    result=asyncio.run(practice(fault=args.fault,capture_dir=args.capture))
    if args.trace:
        print(json.dumps(result,ensure_ascii=False,indent=2))
    else:
        print("Offline scripted teacher. No browser or live inference.")
        for r in result["records"]:
            print(r["record"],r["status"],r["reason"] or "-",len(r["questions"]),"teacher requests,",
                  sum(e["source"]=="local" for e in r["events"]),"local decisions")
    if not result["passed"]:
        raise SystemExit("offline check failed")
