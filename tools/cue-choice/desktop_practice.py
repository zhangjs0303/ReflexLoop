"""Private desktop checklist. CLI uses an offline teacher. No browser or global input."""
import argparse
import asyncio
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import time

if __package__:
    from .checklist_fixture import CASES, NAMES, STEPS, Preview, PreviewCapture, build, draft, sections
    from .reflexloop_pixels import PixelChecklist, VisionWorker
    from .reflexloop_practice import DesktopPractice
    from .reflexloop_pixel_harness import run_pixels, ScreenshotTarget
    from .reflexloop_draft import DeepSeekTarget
else:
    from checklist_fixture import CASES, NAMES, STEPS, Preview, PreviewCapture, build, draft, sections
    from reflexloop_pixels import PixelChecklist, VisionWorker
    from reflexloop_practice import DesktopPractice
    from reflexloop_pixel_harness import run_pixels, ScreenshotTarget
    from reflexloop_draft import DeepSeekTarget

GOAL = "Prepare a delivery quote"
FREE_GOAL = GOAL + ". Complete every section once. Any section order is valid."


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


def _expected(i,tables,*,order=None):
    # Independent of inferred rules and OCR. Read only after input is sealed.
    reference=[]
    for name in (sections(i) if order is None else order):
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
    def __init__(self, *, incremental=False, compare=False, target=None, direct=False, within_ms=420000):
        self.target=target
        self.direct=direct
        self.within_ms=within_ms
        self.goal=GOAL if target is None else FREE_GOAL
        self.compare=compare
        self.incremental=incremental
        self.memory=DesktopPractice(goal=self.goal,steps=STEPS,authority=lambda:"local-demo",
                                    review=self.review,reversible_draft=True)

    async def seal(self):
        if self.frames is None:
            self.frames=(await self.host.request("finish"))["frames"]
            if await self.host.request("image")!={"ok":False}:
                raise RuntimeError("unsealed host")
        return self.frames

    def correct(self, frames):
        if self.observed!=frames or len(frames)!=2*len(STEPS)+1:
            return False
        done=frames[-1]["done"]
        if self.target is None:
            return done==_expected(self.index,self.tables)
        # Any permutation is valid. No fixture itinerary is consulted.
        order=[pair[0] for pair in done]
        return (len(order)==len(STEPS) and set(order)==set(STEPS)
                and done==_expected(self.index,self.tables,order=order))

    async def review(self, final, tables):
        frames=await self.seal()
        return len(tables)==len(STEPS) and self.correct(frames)

    async def one(self, app, i, recognize, retry, *, fault=None, capture_dir=None):
        self.index=i
        record=f"Desktop-{i+1}"
        self.tables=practice_draft(i,tie=fault=="tie")
        self.frames=None
        observed=self.observed=[]
        taps,questions,shots=[],[],[]
        process=await asyncio.create_subprocess_exec(str(app),"--pixels",stdin=-1,stdout=-1,limit=12*1024**2)
        host=self.host=Preview(process)

        stream=PreviewCapture(host,compare=self.compare)
        timings=dict(captureNs=0,ocrNs=0,ocrPixels=0,ocrCalls=0)

        def timed(worker):
            async def scan(png):
                then=time.monotonic_ns()
                timings["ocrCalls"]+=1
                timings["ocrPixels"]+=int.from_bytes(png[16:20],"big")*int.from_bytes(png[20:24],"big")
                try:
                    return await worker(png)
                finally:
                    timings["ocrNs"]+=time.monotonic_ns()-then
            return scan

        async def capture():
            then=time.monotonic_ns()
            rev,png=await stream()
            timings["captureNs"]+=time.monotonic_ns()-then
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
                               recognize=timed(recognize),retry=timed(retry) if retry else None,reuse_receipt_titles=True,
                               incremental_menu=self.incremental)

        class Recorder:
            async def read(self):
                raw=await surface.read()
                if not observed or observed[-1]["revision"]!=raw["revision"]:
                    observed.append(raw)
                return raw

            async def press(self,*args):
                return await surface.press(*args)

        async def authorize(key,goal,spec):
            return key==record and goal==self.goal and dict(spec)==STEPS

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

        def remember(view):
            # A regular decision hook sees the pre-action view, never native fields.
            if self.target is not None:
                observed.append(dict(record=view.record,revision=view.revision,clear=True,
                                     active=view.active,available=list(view.available),
                                     done=list(map(list,view.done)),columns=list(view.columns),
                                     rows=list(map(list,view.rows))))

        async def permit(view,kind,target):
            remember(view)
            if fault=="interrupt" and kind=="open" and target=="Carrier":
                await host.request("interrupt")
            if kind=="open":
                return target in view.available
            flag=view.columns.index("Eligible")+1
            return any(row[0]==target and row[flag]=="true" for row in view.rows)

        async def verify(view):
            remember(view)
            return not view.available and len(view.done)==len(STEPS)

        try:
            if await host.request("load",record=record,sections=self.tables)!={"ok":True}:
                raise RuntimeError("native draft unavailable")
            start=time.monotonic_ns()
            if self.target is None:
                r=await self.memory.run(Recorder(),record=record,authorize=authorize,
                                        choose_section=choose_section,choose_row=choose_row,
                                        permit=permit,verify=verify,within_ms=60000)
            else:
                r=await run_pixels(surface,target=self.target,record=record,goal=self.goal,steps=STEPS,
                                   authority=lambda:"local-demo",authorize=authorize,permit=permit,
                                   verify=verify,skill=None if self.direct else self.memory,
                                   within_ms=self.within_ms)
                questions.extend([e["kind"],e["revision"]] for e in r["harness"])
            frames=await self.seal()
            if self.target is not None and self.direct and r["status"]=="done" and not self.correct(frames):
                r.update(status="inspect",reason="direct-review-denied",retired=True)
            timings.update(elapsedNs=time.monotonic_ns()-start,unchanged=stream.hits,pngBytes=stream.payload)
        finally:
            process.stdin.close()
            try:
                await asyncio.wait_for(process.wait(),5)
            except asyncio.TimeoutError:
                process.kill()
                await process.wait()
        return dict(record=record,**r,taps=taps,questions=questions,frames=frames,observed=observed,
                    captures=shots,timing=timings,retries=surface.retries,scans=surface.scans,titleReuses=surface.title_reuses,
                    menuReads=surface.menu_reads)


async def _batch(demo, *, count, capture_dir, fault=None):
    if sys.platform!="darwin":
        raise RuntimeError("macOS required")
    if capture_dir:
        capture_dir.mkdir(exist_ok=False)
    results=[]
    with tempfile.TemporaryDirectory() as tmp:
        app,ocr=await build(Path(tmp))
        first,second=VisionWorker(ocr,english=True),VisionWorker(ocr)
        try:
            for i in range(count):
                r=await demo.one(app,i,first,second,fault=fault if i==5 else None,capture_dir=capture_dir)
                results.append(r)
                if r["status"]!="done":
                    break
        finally:
            await first.close()
            await second.close()
    return results


async def practice_with_target(target, *, direct=False, count=6, capture_dir=None,
                               incremental=False, compare=False, within_ms=420000):
    """Run the private desktop fixture with a caller-owned screenshot policy.

    External inference is possible only with a target supplied by the caller.
    For direct and learning runs use separate drafts and account for all grants.
    """
    if (type(target) not in (ScreenshotTarget,DeepSeekTarget) or type(direct) is not bool
            or type(count) is not int or not 1<=count<=6
            or type(incremental) is not bool or type(compare) is not bool
            or type(within_ms) is not int or not 1<=within_ms<=1800000):
        raise ValueError("invalid desktop agent configuration")
    demo=Demo(incremental=incremental,compare=compare,target=target,direct=direct,within_ms=within_ms)
    start=time.monotonic_ns()
    records=await _batch(demo,count=count,capture_dir=capture_dir)
    return dict(passed=len(records)==count and all(r["status"]=="done" for r in records),
                mode="direct" if direct else "practice",requestedRecords=count,
                provider=records[0]["provider"],incrementalMenu=incremental,compareImage=compare,
                grants=sum(r["grants"] for r in records),targetRemaining=target.remaining,
                batchNs=time.monotonic_ns()-start,records=records)


async def practice(*,fault=None,capture_dir=None,incremental=False,compare=False):
    demo=Demo(incremental=incremental,compare=compare)
    results=await _batch(demo,count=6,capture_dir=capture_dir,fault=fault)
    ok=len(results)==6 and all(r["status"]=="done" and r["frames"]==r["observed"]
                               and len(r["taps"])==14 for r in results[:5])
    end=results[-1]
    if fault:
        reason,count=("ambiguous-choice",7) if fault=="tie" else ("view-changed",6)
        ok=ok and end["status"]=="inspect" and end["reason"]==reason and len(end["taps"])==count and end["retired"]
    else:
        ok=ok and end["status"]=="done" and len(end["taps"])==14 and end["frames"]==end["observed"]
    return dict(passed=ok,teacher="offline scripted",modelCalls=0,fault=fault,records=results,
                incrementalMenu=incremental,compareImage=compare)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--compare-image",action="store_true")
    parser.add_argument("--incremental-menu",action="store_true")
    parser.add_argument("--trace",action="store_true")
    parser.add_argument("--fault",choices=("tie","interrupt"))
    parser.add_argument("--capture",type=Path)
    args=parser.parse_args()
    result=asyncio.run(practice(fault=args.fault,capture_dir=args.capture,incremental=args.incremental_menu,compare=args.compare_image))
    if args.trace:
        print(json.dumps(result,ensure_ascii=False,indent=2))
    else:
        print("Offline scripted teacher. No browser or live inference.")
        for r in result["records"]:
            print(r["record"],r["status"],r["reason"] or "-",len(r["questions"]),"teacher requests,",
                  sum(e["source"]=="local" for e in r["events"]),"local decisions")
        print(sum(len(r["menuReads"]) for r in result["records"]), "receipt crops,",
              sum(r["timing"]["unchanged"] for r in result["records"]), "identical rechecks,",
              round(sum(r["timing"]["elapsedNs"] for r in result["records"])/1e6), "ms inside drafts")
    if not result["passed"]:
        raise SystemExit("offline check failed")
