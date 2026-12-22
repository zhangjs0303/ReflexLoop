"""Offline integration walkthrough with trusted Chromium input and two test readers."""
import argparse
import asyncio
import json
from pathlib import Path
import subprocess
from playwright.async_api import async_playwright
from reflexloop_switch import RowSource, SwitchSession

FIRST = "Enable the preview with the earliest scheduled date"
LAST = "Enable the preview with the latest scheduled date"
# Reuse row-practice.cjs inputs. Return to the original instruction after
# the reversal. The actions are computed online, no target or click tape.
CASES = [
    (0, [1, 2, 3, 4], FIRST), (0, [2, 5, 6, 7], FIRST),
    (0, [5, 4, 3, 1], FIRST), (0, [7, 1, 4, 6], FIRST),
    (0, [2, 4, 1, 6], FIRST), (1, [21, 8, 15], FIRST),
    (2, [27, 30, 9, 11], FIRST), (2, [30, 27, 9, 11], LAST),
    (2, [9, 12, 14, 3], FIRST), (1, [22, 9, 6], FIRST),
]


def require(condition, reason):
    if not condition:
        raise RuntimeError(reason)


class Preview:
    """One offline page, no concurrent writer, no network, no system pointer."""

    def __init__(self, page, view):
        self.page = page
        self.view = view
        self.visit = 1
        self.task = None
        self.choices = self.approvals = self.reads = 0
        self.approved = None

    async def read(self):
        return await self.view.evaluate("o => o.read()")

    async def capture(self):
        before = await self.read()
        png = await self.page.screenshot(type="png", scale="css", caret="initial")
        require(before == await self.read(), "unstable frame")
        return png, before["version"]

    async def recognize(self, _png):
        # This optional test reader supplies label text and box only.
        return await self.page.evaluate("""() => ({width:innerWidth,height:innerHeight,
            lines:[...document.querySelectorAll('section label')].map(el=>{
                const {x,y,width,height}=el.getBoundingClientRect();
                return {text:el.textContent,x:Math.round(x),y:Math.round(y),
                    width:Math.round(width),height:Math.round(height),confidence:1};
            })})""")

    async def choose(self, task):
        self.choices += 1
        ordered = sorted(task["rows"], key=lambda r: r["values"]["date"])
        return ordered[0 if task["instruction"] == FIRST else -1]["text"]

    async def approve(self, task, goal):
        # Authorization checks availability, not the answer to the date task.
        self.approvals += 1
        self.approved = goal["text"]
        return task == self.task and goal["on"] and any(
            row["available"] and row["text"] == goal["text"] for row in (await self.read())["rows"])

    async def read_state(self, _png, text):
        self.reads += 1
        matches = [r for r in (await self.read())["rows"] if r["text"] == text]
        if len(matches) != 1:
            return {"op": "stop"}
        return {"op": "observed", "text": text, "on": matches[0]["on"]}

    async def permit(self, grant):
        screen = await self.read()
        rows = screen["rows"]
        boxes = [{k: row[k] for k in ("x", "y", "width", "height", "text")} for row in rows]
        ok = (not screen["blocked"] and screen["version"] == grant["version"]
              and grant["inventory"] == boxes and all(r["available"] for r in rows))
        action = grant["action"]
        if action:
            ok = ok and any(r["text"] == grant["intent"]["text"]
                            and action["x"] == r["x"] + r["width"]/2
                            and action["y"] == r["y"] + r["height"]/2 for r in rows)
        reply = dict(allowed=ok, uniformPolarity=True, verifiedMarks=ok, sameMarkFamily=ok)
        if grant.get("operation") == "observe":
            reply["allowObservation"] = ok
        return reply

    async def act(self, before, point, commit):
        require(before == await self.capture(), "surface changed")
        commit()
        await self.page.mouse.click(*point)
        return await self.capture()

    def session(self, pixels):
        return SwitchSession(authority=lambda: "isolated-offline-preview", visit=lambda: self.visit,
                             capture=self.capture, act=self.act, permit=self.permit,
                             exclusive_reversible=True, learn_from_peers=True, edge_tolerance=True,
                             read_state=self.read_state, pixel_labels=pixels,
                             mac_ocr="en-US" if pixels else None,
                             recognize=None if pixels else self.recognize,
                             row_source=RowSource(snapshot=lambda: self.task, choose=self.choose,
                                                  approve=self.approve))


async def practice(pixels=False, log=None):
    fixture = Path(__file__).with_name("settings-view.cjs")
    assets = json.loads(subprocess.check_output(["node", str(fixture)]))
    reports = []
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True, args=["--disable-gpu", "--disable-background-networking"])
        try:
            page = await browser.new_page(offline=True, service_workers="block",
                                          viewport={"width": 900, "height": 570}, device_scale_factor=1)
            await page.route("**/*", lambda r: r.abort())
            await page.set_content(assets["markup"])
            view = await page.evaluate_handle(assets["mount"], assets["defaults"])
            owner = Preview(page, view)
            async with owner.session(pixels) as session:
                for revision, (index, days, instruction) in enumerate(CASES, 1):
                    if (await owner.read())["index"] != index:
                        owner.visit += 1
                        await view.evaluate("(o,i)=>o.show(i)", index)
                    await page.evaluate("async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))}")
                    before = await owner.read()
                    names = [pair[0] for pair in assets["defaults"][index]]
                    owner.task = dict(instruction=instruction, revision=revision, on=True,
                                      rows=[dict(text=k, values={"date": f"2026-01-{v:02d}"})
                                            for k, v in zip(names, days)])
                    owner.approved = None
                    reads, choices, approvals = owner.reads, owner.choices, owner.approvals
                    result = await session.run_rows(reuse_choice=True, allow_local=True)
                    after = await owner.read()
                    events = after["events"][len(before["events"]):]
                    # Score only after the controller returns, including untouched controls.
                    target = days.index((min if instruction == FIRST else max)(days))
                    changed = not before["rows"][target]["on"]
                    passed = (result["status"] == ("changed" if changed else "already")
                              and owner.approved == names[target] and owner.approvals == approvals+1
                              and len(events) == int(changed)
                              and all(e["trusted"] and e["text"] == names[target] for e in events)
                              and all(r["on"] == (i == target or before["rows"][i]["on"])
                                      for i, r in enumerate(after["rows"])))
                    record = dict(step=revision, panel="ABC"[index], days=days, instruction=instruction,
                                  label=owner.approved, events=events, passed=passed, result=result,
                                  teacherChoices=owner.choices-choices, stateReads=owner.reads-reads)
                    reports.append(record)
                    if log:
                        log(record)
                    require(passed, f"Step {revision} stopped: {result.get('reason', result['status'])}")
        finally:
            await browser.close()
    return reports


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pixels", action="store_true", help="Apple Vision label reader on macOS")
    parser.add_argument("--trace", action="store_true", help="JSON lines")
    args = parser.parse_args()

    def show(item):
        if args.trace:
            print(json.dumps(item))
        else:
            result = item["result"]
            choice = result.get("choice", {})
            print(f'{item["step"]:2} {item["panel"]} {item["label"] or "-":<5} '
                  f'{choice.get("source","-"):6} {result.get("route","-"):6} '
                  f'{result["status"]:8} {choice.get("stage","-"):10} {len(item["events"])}')

    if not args.trace:
        print("Offline Chromium | scripted choice and state teachers")
        print(" # UI label choice switch effect   rule       clicks")
    asyncio.run(practice(args.pixels, show))
