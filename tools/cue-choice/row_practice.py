"""Offline integration walkthrough with trusted Chromium input and two test readers."""
import argparse
import asyncio
from contextlib import AsyncExitStack
from canvas_source import CanvasSource
from panel_owner import PanelOwner
import json
from hashlib import sha256
from pathlib import Path
import subprocess
import tempfile
from time import monotonic
from playwright.async_api import async_playwright
from reflexloop_switch import RowSource, ScreenSource, SwitchSession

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

    def __init__(self, page, view, *, locked_returns=False):
        self.page = page
        self.view = view
        self.panel = PanelOwner(settled=self.settled, exclusive_writers=True, locked_returns=locked_returns)
        for event in ("close", "crash", "framenavigated", "popup"):
            page.on(event, lambda *_: self.panel.invalidate())
        self.captures = self.grants = 0
        self.frames = {}
        self.action_checks = []
        self.task = self.observed = None
        self.choices = self.approvals = self.reads = 0
        self.approved = None

    async def settled(self):
        # This sandbox has no timers, remote content, background writers
        # or styles that animate. A frame barrier alone cannot ensure that.
        return await self.page.evaluate("""async()=>{
            await document.fonts.ready;
            await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())));
            return document.fonts.status==="loaded" && !document.getAnimations().length;
        }""")

    async def show(self, index):
        async def navigate():
            await self.view.evaluate("(o,i)=>o.show(i)", index)
        await self.panel.update(navigate, navigation=True)

    async def notice(self, visible):
        await self.panel.update(lambda: self.view.evaluate("(o,v)=>o.notice(v)", visible))

    async def read(self):
        return await self.view.evaluate("o => o.read()")

    async def capture(self):
        self.captures += 1
        before = await self.read()
        png = await self.page.screenshot(type="png", scale="css", caret="initial")
        require(before == await self.read(), "unstable frame")
        digest = sha256(png).hexdigest()
        self.frames.setdefault("before", digest)
        self.frames["after"] = digest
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
        ordered = sorted(task["rows"], key=lambda r: next(iter(r["values"].values())))
        return ordered[0 if task["instruction"] == FIRST else -1]["text"]

    async def approve(self, task, goal):
        # Authorization checks availability, not the answer to the date task.
        self.approvals += 1
        self.approved = goal["text"]
        self.observed = task["rows"]
        return all(task[k] == self.task[k] for k in ("instruction", "revision", "on")) and goal["on"] and any(
            row["available"] and row["text"] == goal["text"] for row in (await self.read())["rows"])

    async def read_state(self, _png, text):
        self.reads += 1
        matches = [r for r in (await self.read())["rows"] if r["text"] == text]
        if len(matches) != 1:
            return {"op": "stop"}
        return {"op": "observed", "text": text, "on": matches[0]["on"]}

    async def permit(self, grant):
        self.grants += 1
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
        else:
            signature = json.dumps(grant, sort_keys=True, separators=(",", ":")).encode()
            self.action_checks.append(sha256(signature).hexdigest())
        return reply

    async def act(self, before, point, commit):
        require(before == await self.capture(), "surface changed")
        self.frames["dispatch"] = sha256(before[0]).hexdigest()
        commit()
        await self.page.mouse.click(*point)
        return await self.capture()

    def session(self, pixels, sheet=None, reuse_cells=True, reader=None, reuse_parts=False, *, deepseek=None, node="node", always_ask=False, storage=None):
        callbacks = dict(snapshot=lambda: self.task, choose=self.choose if deepseek is None else None, approve=self.approve)
        if sheet is None:
            source = RowSource(**callbacks)
        else:
            async def capture_sheet():
                png = await reader.capture() if reader else await sheet.screenshot(type="png", scale="css", caret="initial")
                self.frames.setdefault("source", sha256(png).hexdigest())
                return png
            source = ScreenSource(**callbacks, capture=capture_sheet, columns=["Service", "Date"],
                                  mac_ocr="en-US", reuse_cells=reuse_cells, parallel_views=True, reuse_parts=reuse_parts)
        return SwitchSession(authority=lambda: "isolated-offline-preview", visit=self.panel.visit,
                             return_lease=self.panel.reservation,
                             capture=self.capture, act=self.act, permit=self.permit,
                             exclusive_reversible=True, learn_from_peers=True, edge_tolerance=True,
                             read_state=self.read_state if deepseek is None else None, deepseek=deepseek,
                             node=node, pixel_labels=pixels, always_ask=always_ask,
                             mac_ocr="en-US" if pixels else None,
                             recognize=None if pixels else self.recognize,
                             row_source=source, **(storage or {}))


async def practice(pixels=False, log=None, *, screen=False, reuse_cells=True, canvas_checks=False,
                   observe=False, arrival_ms=0, reuse_parts=False, locked_returns=False,
                   deepseek=None, node="node", always_ask=False, restart=False, _half=None):
    if restart:
        if not screen or deepseek is not None or _half:
            raise ValueError("restart requires the offline screen walkthrough")
        combined = []
        with tempfile.TemporaryDirectory(prefix="reflexloop-restart-") as directory:
            for phase in ("learn", "resume"):
                combined.extend(await practice(pixels, log, screen=True, reuse_cells=reuse_cells,
                    canvas_checks=canvas_checks, observe=observe, arrival_ms=arrival_ms,
                    reuse_parts=reuse_parts, locked_returns=locked_returns, node=node,
                    always_ask=always_ask, _half=(phase, directory)))
        return combined
    storage = {}
    if _half:
        phase, directory = _half
        opt = dict(directory=directory, domain="offline-two-view-preview-v1")
        storage = dict(memory=dict(**opt, retainCrops=True))
        if not always_ask:
            storage["choice_memory"] = dict(**opt, retainEvidence=True)
    if always_ask and not screen:
        raise ValueError("always_ask requires screen mode")
    if deepseek is not None and not screen:
        raise ValueError("screen mode required for the optional image teacher")
    if reuse_parts and (not screen or not reuse_cells):
        raise ValueError("part reuse requires screen and cell reuse")
    if (type(arrival_ms) is not int or not 0 <= arrival_ms <= 2000 or type(observe) is not bool
            or (arrival_ms or observe) and not screen):
        raise ValueError("observation requires screen mode and 0 to 2000 ms")
    if canvas_checks and not screen:
        raise ValueError("canvas checks require screen mode")
    pixels = pixels or screen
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
            owner = Preview(page, view, locked_returns=locked_returns)
            sheet = None
            if screen:
                canvas = json.loads(subprocess.check_output(["node", str(fixture.with_name("row-sheet.cjs"))]))
                sheet = await browser.new_page(offline=True, service_workers="block",
                                               viewport={"width": 840, "height": 520}, device_scale_factor=1)
                await sheet.route("**/*", lambda r: r.abort())
                await sheet.set_content(canvas["markup"])
            async with AsyncExitStack() as stack:
                reader = None
                if canvas_checks:
                    reader = await stack.enter_async_context(CanvasSource(
                        sheet, revision=lambda: owner.task["revision"]))
                session = await stack.enter_async_context(owner.session(
                    pixels, sheet, reuse_cells, reader, reuse_parts, deepseek=deepseek, node=node, always_ask=always_ask, storage=storage))
                visited = set()
                for revision, (index, days, instruction) in enumerate(CASES, 1):
                    if _half and (phase == "learn") != (index == 0):
                        continue
                    including_nav = monotonic()
                    if not visited or (await owner.read())["index"] != index:
                        await owner.show(index)
                    else:
                        require(await owner.settled(), "unstable panel")
                    before = await owner.read()
                    names = [pair[0] for pair in assets["defaults"][index]]
                    owner.task = None
                    pending = dict(instruction=instruction, revision=revision, on=True)
                    cells = [[k, f"2026-01-{v:02d}"] for k, v in zip(names, days)]
                    if screen:
                        await sheet.evaluate(canvas["draw"], [["Service", "Date"], *cells])
                    else:
                        pending["rows"] = [dict(text=k, values={"date": v}) for k, v in cells]
                    owner.approved = owner.observed = None
                    reads, choices, approvals = owner.reads, owner.choices, owner.approvals
                    owner.frames = {}
                    owner.action_checks = []
                    captures, grants = owner.captures, owner.grants
                    if reader:
                        exports, rechecks = reader.exports, reader.rechecks
                    # Same scheduled handoff in both modes, only for the first
                    # B and C visits. No command is published during the gap.
                    queued = screen and bool(visited) and index not in visited
                    visited.add(index)
                    delay = arrival_ms if queued else 0
                    start = monotonic()
                    published = None

                    async def ready():
                        nonlocal published
                        remaining = start + delay/1000 - monotonic()
                        if remaining > 0:
                            await asyncio.sleep(remaining)
                        owner.task = pending
                        published = monotonic()
                        return pending["revision"]

                    run = dict(reuse_choice=not always_ask, allow_local=not always_ask)
                    if deepseek is not None:
                        run.update(timeout_ms=240000, dispatch_within_ms=155000)
                    if observe and queued:
                        result = await owner.panel.execute(session.run_rows_on_arrival, ready, **run)
                    else:
                        await ready()
                        result = await owner.panel.execute(session.run_rows, **run)
                    end = monotonic()
                    delivery = dict(includingSetupMs=(end-including_nav)*1000,
                                    panelCaptures=owner.captures-captures, grants=owner.grants-grants,
                                    observe=observe and queued, delayMs=delay,
                                    totalMs=(end-start)*1000,
                                    waitMs=None if published is None else (published-start)*1000,
                                    responseMs=None if published is None else (end-published)*1000)
                    result["sourceExports"] = reader.exports-exports if reader else result.get("sourceCaptures", 0)
                    result["canvasRechecks"] = reader.rechecks-rechecks if reader else 0
                    after = await owner.read()
                    events = after["events"][len(before["events"]):]
                    # Score only after the controller returns, including untouched controls.
                    target = days.index((min if instruction == FIRST else max)(days))
                    changed = not before["rows"][target]["on"]
                    decoded = [[r["text"], *r["values"].values()] for r in (owner.observed or [])]
                    passed = (decoded == cells and result["status"] == ("changed" if changed else "already")
                              and owner.approved == names[target] and owner.approvals == approvals+1
                              and len(events) == int(changed)
                              and all(e["trusted"] and e["text"] == names[target] for e in events)
                              and all(r["on"] == (i == target or before["rows"][i]["on"])
                                      for i, r in enumerate(after["rows"])))
                    settings = dict(screen=screen, reuseCells=reuse_cells, reuseParts=reuse_parts,
                                    canvasChecks=canvas_checks, observe=observe, arrivalMs=arrival_ms,
                                    lockedReturns=locked_returns,
                                    teacher="scripted" if deepseek is None else "harness-interface")
                    if _half:
                        settings["restartAfter"] = 5
                        delivery["phase"] = phase
                    record = dict(alwaysAsk=always_ask, frames=owner.frames.copy(), settings=settings,
                                  actionChecks=owner.action_checks.copy(), step=revision,
                                  panel="ABC"[index], days=days, instruction=instruction,
                                  delivery=delivery, label=owner.approved, observed=decoded, events=events, passed=passed, result=result,
                                  teacherChoices=owner.choices-choices, stateReads=owner.reads-reads)
                    if deepseek is not None:
                        record["teacherChoices"] = sum(e["role"]=="sheet" and e["authorized"]
                                                       for e in result.get("uploads", []))
                        record["stateReads"] = sum(e["role"]=="switch" and e["authorized"]
                                                   for e in result.get("uploads", []))
                    reports.append(record)
                    if log:
                        log(record)
                    require(passed, f"Step {revision} stopped: {result.get('reason', result['status'])}")
                if _half and phase == "learn":
                    require(await session.save_and_close() == {"saved": True}, "failed checkpoint")
        finally:
            await browser.close()
    return reports


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pixels", action="store_true", help="Apple Vision label reader on macOS")
    parser.add_argument("--screen", action="store_true", help="read a separate Canvas and switch labels with Apple Vision")
    parser.add_argument("--fresh-cells", action="store_true", help="always OCR the Canvas in --screen mode")
    parser.add_argument("--canvas-checks", action="store_true", help="exact renderer rechecks on the isolated source")
    parser.add_argument("--observe", action="store_true", help="observe B and C while waiting for publication")
    parser.add_argument("--arrival-ms", type=int, default=0, help="simulate source delay for B and C in both modes")
    parser.add_argument("--reuse-parts", action="store_true", help="compose exact numeric strips after shadow checks")
    parser.add_argument("--locked-returns", action="store_true", help="reserve rendered visits on this isolated preview")
    parser.add_argument("--always-ask", action="store_true", help="shared locator with teacher-only row and state decisions")
    parser.add_argument("--restart", action="store_true", help="restart Chromium and the worker after A in a temporary directory")
    parser.add_argument("--trace", action="store_true", help="JSON lines")
    args = parser.parse_args()
    if not 0 <= args.arrival_ms <= 2000 or (args.observe or args.arrival_ms) and not args.screen:
        parser.error("--observe and --arrival-ms require --screen and 0 to 2000 ms")
    if args.reuse_parts and (not args.screen or args.fresh_cells):
        parser.error("--reuse-parts requires --screen and cell reuse")
    if args.restart and not args.screen:
        parser.error("--restart requires --screen")
    if args.always_ask and not args.screen:
        parser.error("--always-ask requires --screen")
    if args.canvas_checks and not args.screen:
        parser.error("--canvas-checks requires --screen")
    if args.fresh_cells and not args.screen:
        parser.error("--fresh-cells requires --screen")

    def show(item):
        if args.trace:
            print(json.dumps(item))
        else:
            result = item["result"]
            choice = result.get("choice", {})
            extra = ""
            if args.screen:
                sheet = result.get("sheet", {})
                matches = f'{sheet.get("hits", "-")}/{sheet.get("cells", "-")}'
                calls = result.get("macOCR", {}).get("completed", "-")
                scan = {True: "yes", False: "no", None: "-"}.get(sheet.get("ocr"))
                extra = f'      {matches:>5} {scan:>6} {calls:>6} {result.get("sourceCaptures", "-"):>6} {result["sourceExports"]:>5} {result["canvasRechecks"]:>5}'
                if args.reuse_parts:
                    parts = sheet.get("parts", {})
                    extra += f' {parts.get("composed","-"):>5} {parts.get("checked","-"):>5}'
                d = item["delivery"]
                response = d["responseMs"]
                extra += f' {round(response) if response is not None else "-":>6} {d["totalMs"]:6.0f}'
            if args.locked_returns:
                watch = result.get("watch", {})
                extra += f' {watch.get("mode","-"):>13} {watch.get("samples","-"):>5}'
            print(f'{item["step"]:2} {item["panel"]} {item["label"] or "-":<5} '
                  f'{choice.get("source","-"):6} {result.get("route","-"):6} '
                  f'{result["status"]:8} {choice.get("stage","-"):10} {len(item["events"])}{extra}')

    if not args.trace:
        print("Offline Chromium | scripted choice and state teachers")
        print(" # UI label choice switch effect   rule       clicks" +
              (("  hits srcOCR dstOCR checks   PNG  live" + (" parts check" if args.reuse_parts else "") +
                "  reply  total") if args.screen else "") + ("         watch reads" if args.locked_returns else ""))
    asyncio.run(practice(args.pixels, show, screen=args.screen, reuse_cells=not args.fresh_cells,
                         canvas_checks=args.canvas_checks, observe=args.observe,
                         arrival_ms=args.arrival_ms, reuse_parts=args.reuse_parts,
                         locked_returns=args.locked_returns, always_ask=args.always_ask, restart=args.restart))
