"""Offline Chromium to AppKit walkthrough. No live model and no system input."""
import argparse
import asyncio
import base64
import json
from pathlib import Path
import subprocess
import sys
import tempfile

from playwright.async_api import async_playwright
from fragment_agent import NAMES, STEPS, sections, series


class Preview:
    """Single-owner pipe to the bundled private NSView. Never connect to external apps."""
    def __init__(self, process):
        self._p = process
        self._busy = self._closed = False

    async def request(self, op, **args):
        if self._busy or self._closed:
            raise RuntimeError("preview unavailable")
        self._busy = True
        try:
            self._p.stdin.write((json.dumps(dict(op=op, **args))+"\n").encode())
            await self._p.stdin.drain()
            return json.loads(await asyncio.wait_for(self._p.stdout.readline(), 5))
        except BaseException:
            self._closed = True
            raise
        finally:
            self._busy = False

    async def read(self):
        return await self.request("read")

    async def press(self, revision, kind, name, deadline):
        response = await self.request("press", revision=revision, kind=kind, title=name, deadline=deadline)
        return response == {"ok": True}

    async def image(self, path):
        result = await self.request("image")
        path.write_bytes(base64.b64decode(result["png"], validate=True))


def draft(i, tie=False):
    # Different field order, labels, slot order and data. The preview does not
    # receive the teacher's itinerary, rule or expected selection.
    result = []
    order = NAMES[::-1] if i==4 else NAMES[3:]+NAMES[:3]
    for j,title in enumerate(order):
        values = [19+j, 3+j, 76+j, 28+j] if i==4 else [35+j, 103+j, 12+j, 88+j]
        if tie and title == "Carrier":
            values[0] = max(values[2:])
        rows = [[f"{title} {i+1}.{k+1}", str(k!=1).lower(), str(value)] for k,value in enumerate(values)]
        offset = (j+i)%4
        columns = ["Eligible","Score"]
        if i==5:
            columns.reverse()
            rows = [[label,score,flag] for label,flag,score in rows]
        result.append(dict(title=title,columns=columns,rows=rows[offset:]+rows[:offset]))
    return result


async def train():
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True)
        try:
            ctx = await browser.new_context(offline=True,service_workers="block")
            records, checklist = await series(ctx, True, handoff=True)
        finally:
            await browser.close()
    return records, checklist


async def native(host, skill, i, *, fault=None, capture=None):
    record = "Desktop-"+str(i+1)
    tables = draft(i, tie=fault=="tie")
    if await host.request("load",sections=tables,record=record) != {"ok":True}:
        raise RuntimeError("preview unavailable")
    calls, grants = [], []

    async def authorize(key, goal, steps):
        return key == record and goal=="Prepare a delivery quote" and dict(steps)==STEPS

    async def choose(view):
        # Scripted teacher. Only consulted for unlearned menu choices.
        answer = sections(i)[len(view.done)]
        calls.append(answer)
        return answer

    async def permit(view, kind, name):
        grants.append([kind,name])
        if capture and (view.active is not None or len(view.done) in (0,2,5)):
            await host.image(capture/f"{record}-{len(grants):02}.png")
        if fault=="interrupt" and name=="Carrier":
            await host.request("interrupt")
        if kind == "open":
            return name in view.available and view.record==record
        flag = 1 + view.columns.index("Eligible")
        return name in [row[0] for row in view.rows if row[flag]=="true"] and view.record==record

    async def verify(view):
        return view.record==record and len(view.done)==len(NAMES) and not view.available

    result = await skill.run(host, record=record, authorize=authorize, choose_section=choose,
                             permit=permit, verify=verify)
    end = await host.read()
    if capture:
        await host.image(capture/f"{record}-final.png")
    if fault is None:
        # Independent fixture check after all actions. No row oracle in permit.
        expected = []
        for name in sections(i):
            table = next(t for t in tables if t["title"]==name)
            eligible, score = (1,2) if i==4 else (2,1)
            choices = [r for r in table["rows"] if r[eligible]=="true"]
            best = min if name=="Packaging" else max
            expected.append([name,best(choices,key=lambda r:int(r[score]))[0]])
        if (end["done"]!=expected or result["status"]!="done" or len(grants)!=14
                or calls!=[name for j,name in enumerate(sections(i)) if j not in (2,3,4)]):
            raise RuntimeError((result,end,calls))
    return dict(record=record, inputs=tables, teacher=calls, grants=grants, final=end, **result)


async def practice(fault=None, capture=None):
    if sys.platform!="darwin":
        raise RuntimeError("the AppKit preview requires macOS")
    if capture:
        capture.mkdir(exist_ok=False)
    with tempfile.TemporaryDirectory() as temp:
        exe = Path(temp)/"preview"
        source = Path(__file__).resolve().parent/"macos"/"ChecklistPreview.swift"
        await asyncio.to_thread(subprocess.run,
            ["/usr/bin/swiftc","-parse-as-library",str(source),"-o",str(exe)], check=True)
        records, skill = await train()
        process = await asyncio.create_subprocess_exec(str(exe),stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,limit=4*1024*1024)
        try:
            host = Preview(process)
            target = [await native(host,skill,4,capture=capture),
                      await native(host,skill,5,fault=fault,capture=capture)]
        finally:
            process.stdin.close()
            try:
                await asyncio.wait_for(process.wait(),5)
            except asyncio.TimeoutError:
                process.kill()
                await process.wait()
    if fault:
        last = target[-1]
        reason = "interrupted" if fault=="interrupt" else "ambiguous-choice"
        if (last["reason"]!=reason or last["status"]!="inspect" or len(last["final"]["done"])!=3
                or not last["retired"]):
            raise RuntimeError(last)
    return dict(teacher="offline scripted teacher", modelCalls=0, source=records, desktop=target)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--trace", action="store_true")
    parser.add_argument("--capture", type=Path)
    parser.add_argument("--fault", choices=["tie","interrupt"])
    args = parser.parse_args()
    data = asyncio.run(practice(args.fault,args.capture))
    if args.trace:
        print(json.dumps(data,indent=2,ensure_ascii=False))
    else:
        print("Four scripted Chromium drafts. Source closed. No model calls.")
        for r in data["desktop"]:
            print(r["record"],r["status"],r["reason"] or "-",len(r["teacher"]),"teacher decisions,",
                  sum(e["source"]=="local" and e["confirmed"] for e in r["events"]),"local actions")
