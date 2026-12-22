"""Python 3.10+ bridge to one in-memory ReflexLoop switch pilot.

The owner must provide an exclusive, isolated, reversible setting surface.
No background mouse hook, screenshot API or online service is installed.
"""
import asyncio
import base64
import contextlib
import hashlib
import json
import os
import sys
import time
from pathlib import Path

__all__ = ["SwitchSession", "PanelReservation", "RowSource", "ScreenSource", "DeepSeekScreens"]
_LIMIT = 12 * 1024 * 1024
_MAX_PNG = 8 * 1024 * 1024


def _need(ok):
    if not ok:
        raise ValueError("invalid or stale switch transaction")


def _version(v):
    return ((type(v) is int and 0 < v < 2**53) or
            (type(v) is str and v.strip() == v and 0 < len(v) <= 512))


def _pack(shot):
    _need(type(shot) is tuple and len(shot) == 2)
    png, version = shot
    _need(type(png) is bytes and 45 <= len(png) <= _MAX_PNG and _version(version))
    return {"png": base64.b64encode(png).decode("ascii"), "version": version}


class RowSource:
    """Callbacks for one trusted source of structured, reversible tasks.

    snapshot() is a cheap synchronous read of the current task and revision.
    await choose(task) returns one exact label or None. await approve(task,
    goal) returns a strict bool. Neither callback can dispatch an input.
    """
    __slots__ = ("_snapshot", "_choose", "_approve")

    def __init__(self, *, snapshot, choose, approve):
        _need(callable(snapshot) and callable(approve) and
              (callable(choose) or type(self) is ScreenSource and choose is None))
        self._snapshot, self._choose, self._approve = snapshot, choose, approve

    def _read(self):
        return self._encode(self._snapshot())

    @staticmethod
    def _encode(task):
        _need(type(task) is dict and set(task) == {"revision", "instruction", "on", "rows"})
        _need(type(task["revision"]) is int and 0 <= task["revision"] < 2**53
              and type(task["instruction"]) is str and 0 < len(task["instruction"]) <= 256
              and type(task["on"]) is bool)
        rows = task["rows"]
        _need(type(rows) is list and 2 <= len(rows) <= 16)
        for row in rows:
            _need(type(row) is dict and set(row) == {"text", "values"}
                  and type(row["text"]) is str and 0 < len(row["text"]) <= 256)
            values = row["values"]
            _need(type(values) is dict and 1 <= len(values) <= 8)
            for k, v in values.items():
                _need(type(k) is str and 0 < len(k) <= 48)
                _need(type(v) is bool or type(v) is int and abs(v) < 2**53
                      or type(v) is str and len(v) == 10)
        # Distinguish False from 0 and pin order, label, type, value and
        # intent. The shared Node core also validates dates and the schema.
        return json.dumps(task, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


class ScreenSource(RowSource):
    """One versioned source view, independent of the destination panel.

    snapshot() returns only instruction, on and revision. capture() is an
    async PNG reader. The host must guard both views through the commit.
    Omit choose only for a SwitchSession with an explicit DeepSeekScreens.
    """
    __slots__ = ("_capture", "_recognize", "_options")

    def __init__(self, *, snapshot, capture, columns, choose=None, approve,
                 recognize=None, mac_ocr=None, reuse_cells=False, parallel_views=False, reuse_parts=False):
        super().__init__(snapshot=snapshot, choose=choose, approve=approve)
        _need(callable(capture) and type(reuse_cells) is bool and type(parallel_views) is bool
              and type(reuse_parts) is bool and (not reuse_parts or reuse_cells)
              and type(columns) in (list, tuple) and 2 <= len(columns) <= 9
              and all(type(k) is str and k.strip() == k and 0 < len(k) <= 48 for k in columns)
              and len({k.lower() for k in columns}) == len(columns))
        if mac_ocr is None:
            _need(callable(recognize))
        else:
            _need(sys.platform == "darwin" and type(mac_ocr) is str
                  and mac_ocr in ("auto", "en-US") and recognize is None)
        self._capture, self._recognize = capture, recognize
        self._options = {"columns": list(columns), "macOCR": mac_ocr, "reuseCells": reuse_cells,
                         "parallelViews": parallel_views, "reuseParts": reuse_parts}

    def _read(self):
        task = self._snapshot()
        _need(type(task) is dict and set(task) == {"revision", "instruction", "on"}
              and type(task["revision"]) is int and 0 <= task["revision"] < 2**53
              and type(task["instruction"]) is str and 0 < len(task["instruction"]) <= 256
              and type(task["on"]) is bool)
        return json.dumps(task, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


class DeepSeekScreens:
    """Explicit opt-in for a shared, bounded image teacher on one event loop.

    authorize_upload(role, png, goal) must approve the exact outgoing frame
    after CLI preflight. Every grant counts even on refusal or cancellation.
    """

    def __init__(self, *, authorize_upload, max_calls, allow_upload=False):
        _need(allow_upload is True and callable(authorize_upload)
              and type(max_calls) is int and 0 < max_calls <= 1000000)
        self._authorize = authorize_upload
        self._limit, self._grants, self._busy = max_calls, 0, False

    @property
    def grants(self):
        return self._grants

    @property
    def remaining(self):
        return self._limit - self._grants


class PanelReservation:
    """One-use evidence of a host-held freeze. Does not lock the UI itself.

    Construct only after the host has locked a fully rendered panel.
    Revoke before unrelated changes become possible, including on release.
    """
    __slots__ = ("_visit", "_spent", "_revoked")

    def __init__(self, visit):
        _need(type(visit) is int and 0 <= visit < 2**53)
        self._visit = visit
        self._spent = self._revoked = False

    def revoke(self):
        self._revoked = True

    def _take(self, visit):
        _need(not self._spent and not self._revoked and self._visit == visit)
        self._spent = True


class SwitchSession:
    """All callbacks are async except authority(), visit() and return_lease().

    Optional synchronous return_lease() -> current PanelReservation or None.
    capture() -> (png_bytes, version)
    recognize(png_bytes) -> {width, height, lines}
    pixel_labels=True calls recognize on masked pixels or a cropped word.
    Coordinates must describe the supplied image. No implicit OCR fallback.
    mac_ocr="auto" or "en-US" replaces recognize on macOS in pixel mode.
    read_state(png_bytes, text) -> {op, text, on} or {op: "stop"}
    deepseek=DeepSeekScreens replaces both choose and read_state. Only
    run_rows and run_rows_on_arrival can use that explicit image teacher.
    always_ask=True shares layout transfer but requires teacher choices and
    state reads on every sheet request. Keep both local flags off.
    choice_memory opts into local vote retention. Restored rules need
    a new teacher agreement. Use a dedicated directory and domain.
    permit(request_dict) -> a grant or denial
    act(before, point, commit) -> (new_png_bytes, new_version)
    act must call commit() synchronously exactly once, after a final
    host-local identity check and immediately before the input event.
    """

    def __init__(self, *, authority, visit, capture, recognize=None, mac_ocr=None, read_state=None, deepseek=None,
                 permit, act, exclusive_reversible=False, edge_tolerance=False, return_lease=None,
                 learn_from_peers=False, pixel_labels=False, memory=None, row_source=None, node="node", always_ask=False, choice_memory=None):
        _need(exclusive_reversible is True and type(edge_tolerance) is bool
              and type(learn_from_peers) is bool and type(pixel_labels) is bool)
        if mac_ocr is None:
            _need(callable(recognize))
        else:
            _need(sys.platform == "darwin" and type(mac_ocr) is str
                  and mac_ocr in ("auto", "en-US") and pixel_labels and recognize is None)
        _need(return_lease is None or callable(return_lease))
        _need(row_source is None or type(row_source) in (RowSource, ScreenSource))
        if deepseek is not None:
            _need(type(deepseek) is DeepSeekScreens and type(row_source) is ScreenSource
                  and row_source._choose is None and read_state is None)
        else:
            _need(callable(read_state) and (row_source is None or callable(row_source._choose)))
        _need(type(always_ask) is bool and (not always_ask or type(row_source) is ScreenSource))
        self._always_ask = always_ask
        self._teacher = deepseek
        self._rows = row_source
        self._row_revision = -1
        self._lease = return_lease
        self._authority = authority
        self._visit = visit
        self._capture = capture
        self._recognize = recognize
        self._read = read_state
        self._permit = permit
        self._act = act
        self._init = {"op": "open", "edgeTolerance": edge_tolerance,
                      "learnFromPeers": learn_from_peers, "pixelLabels": pixel_labels}
        if always_ask:
            self._init["alwaysAsk"] = True
        if deepseek is not None:
            self._init.update(deepseek=True, allowUpload=True)
        if mac_ocr is not None:
            self._init["macOCR"] = mac_ocr
        if type(row_source) is ScreenSource:
            _need(not row_source._options["parallelViews"] or mac_ocr is not None)
            self._init["sheet"] = row_source._options
        if memory is not None:
            _need(type(memory) is dict and memory.get("retainCrops") is True)
            self._init["memory"] = memory.copy()
        if choice_memory is not None:
            _need(type(choice_memory) is dict and choice_memory.get("retainEvidence") is True
                  and row_source is not None and not always_ask)
            self._init["choiceMemory"] = {"storage": choice_memory.copy()}
        self._node = node
        self._p = self._owner = None
        self._busy = self._dead = False
        self._serial = 0
        self._last_visit = -1

    async def _send(self, data):
        msg = json.dumps(data, ensure_ascii=False, allow_nan=False,
                         separators=(",", ":")).encode("utf8") + b"\n"
        _need(len(msg) <= _LIMIT)
        self._p.stdin.write(msg)
        await self._p.stdin.drain()

    async def _receive(self):
        line = await self._p.stdout.readline()
        _need(line.endswith(b"\n") and len(line) <= _LIMIT)
        msg = json.loads(line)
        _need(type(msg) is dict)
        return msg

    async def __aenter__(self):
        _need(self._p is None and not self._dead)
        self._owner = self._authority()
        _need(type(self._owner) is str and bool(self._owner.strip()))
        if "choiceMemory" in self._init:
            self._init["choiceMemory"]["owner"] = hashlib.sha256(self._owner.encode()).hexdigest()
        env = {k: os.environ[k] for k in ("PATH", "HOME", "TMPDIR", "TEMP",
               "TMP", "SystemRoot", "LANG", "LC_ALL") if k in os.environ}
        port = Path(__file__).resolve().with_name("switch-port.cjs")
        self._p = await asyncio.create_subprocess_exec(
            self._node, str(port), stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
            limit=_LIMIT, env=env)
        try:
            await self._send(self._init)
            _need(await asyncio.wait_for(self._receive(), 10) == {"ready": True})
        except BaseException:
            await self.close()
            raise
        return self

    async def save_and_close(self):
        """Save opted-in row evidence and/or indicator crops. Ordinary close never saves."""
        _need(not self._busy and not self._dead and self._p is not None
              and ("memory" in self._init or "choiceMemory" in self._init))
        self._busy = True
        try:
            _need(self._authority() == self._owner and self._visit() == self._last_visit)
            await self._send({"op": "remember", "visit": self._last_visit})
            reply = await asyncio.wait_for(self._receive(), 10)
            _need(reply == {"saved": True})
            return reply
        finally:
            self._busy = False
            await self.close()

    async def close(self):
        self._dead = True
        if self._p is not None:
            proc, self._p = self._p, None
            proc.stdin.close()
            if self._teacher and proc.returncode is None:
                with contextlib.suppress(ProcessLookupError):
                    proc.terminate()
            if ("macOCR" in self._init or "sheet" in self._init) and proc.returncode is None:
                # Let the private worker retire its Swift process on EOF.
                with contextlib.suppress(asyncio.TimeoutError):
                    await asyncio.wait_for(proc.wait(), 1)
            if proc.returncode is None:
                with contextlib.suppress(ProcessLookupError):
                    proc.kill()
            await proc.wait()

    async def __aexit__(self, *_):
        await self.close()

    async def set(self, text, on, *, allow_local=False, timeout_ms=30000,
                  dispatch_within_ms=None):
        """Issue one request. Never automatically retry a handoff or inspect."""
        dispatch_ms = timeout_ms if dispatch_within_ms is None else dispatch_within_ms
        _need(type(text) is str and text.strip() == text and 0 < len(text) <= 256)
        _need(type(on) is bool and type(allow_local) is bool)
        return await self._request("set", {"text": text, "on": on, "allowLocal": allow_local,
                                           "timeoutMs": timeout_ms, "dispatchWithinMs": dispatch_ms})

    async def prepare(self, *, max_age_ms=3000, timeout_ms=30000):
        """Observe a new authorized visit without proposing an input or asking a teacher."""
        _need(type(max_age_ms) is int and 1 <= max_age_ms <= 10000)
        return await self._request("prepare", {"maxAgeMs": max_age_ms, "timeoutMs": timeout_ms})

    async def run_planned(self, decide, *, revision, allow_local=False, overlap=True, early_layout=False,
                          timeout_ms=30000, dispatch_within_ms=None):
        """One asynchronous goal, independent of the GUI, under one dispatch deadline."""
        dispatch_ms = timeout_ms if dispatch_within_ms is None else dispatch_within_ms
        _need(callable(decide) and callable(revision) and type(overlap) is bool
              and type(allow_local) is bool)
        _need(type(early_layout) is bool and (not early_layout or
              ("macOCR" in self._init and overlap and allow_local)))
        epoch = revision()
        _need(type(epoch) is int and 0 <= epoch < 2**53)
        return await self._request("planned", {"epoch": epoch, "overlap": overlap,
                                   "earlyLayout": early_layout,
                                   "allowLocal": allow_local, "timeoutMs": timeout_ms,
                                   "dispatchWithinMs": dispatch_ms}, decide, revision)

    async def run_on_arrival(self, receive, *, revision, allow_local=False, early_layout=False,
                             max_frames=12, timeout_ms=30000, dispatch_within_ms=None):
        """Read a newly authorized visit while awaiting a versioned instruction.

        receive() returns {text, on, revision} or None. No lease is used.
        The total timeout starts now. The shorter dispatch window starts
        when receive returns and includes any outstanding capture or OCR.
        """
        dispatch_ms = timeout_ms if dispatch_within_ms is None else dispatch_within_ms
        _need(callable(receive) and callable(revision) and type(allow_local) is bool
              and type(max_frames) is int and 1 <= max_frames <= 24)
        _need(type(early_layout) is bool and (not early_layout or
              ("macOCR" in self._init and allow_local)))
        return await self._request("arrival", {"maxFrames": max_frames, "earlyLayout": early_layout,
                                   "allowLocal": allow_local, "timeoutMs": timeout_ms,
                                   "dispatchWithinMs": dispatch_ms}, receive, revision)

    async def run_rows(self, *, reuse_choice=False, allow_local=False, timeout_ms=30000,
                       dispatch_within_ms=None):
        """Choose a row and operate its switch under one shared deadline."""
        _need(self._rows is not None and not self._dead and not self._busy
              and type(allow_local) is bool and type(reuse_choice) is bool)
        dispatch_ms = timeout_ms if dispatch_within_ms is None else dispatch_within_ms
        return await self._request("rows", {"reuseChoice": reuse_choice, "allowLocal": allow_local,
                                   "timeoutMs": timeout_ms, "dispatchWithinMs": dispatch_ms})

    async def run_rows_on_arrival(self, ready, *, reuse_choice=False, allow_local=False,
                                  max_frames=12, timeout_ms=30000, dispatch_within_ms=None):
        """Observe a new destination while awaiting a ScreenSource revision.

        Awaitable ready() returns the published revision or None. The live
        snapshot must match on delivery and through commit. Only the total
        timeout includes the wait. No source reads or grants before delivery.
        """
        _need(type(self._rows) is ScreenSource and callable(ready)
              and type(allow_local) is bool and type(reuse_choice) is bool
              and type(max_frames) is int and 1 <= max_frames <= 24)
        dispatch_ms = timeout_ms if dispatch_within_ms is None else dispatch_within_ms
        return await self._request("sheetArrival", {"maxFrames": max_frames,
                                   "reuseChoice": reuse_choice, "allowLocal": allow_local,
                                   "timeoutMs": timeout_ms, "dispatchWithinMs": dispatch_ms}, ready)

    async def _request(self, operation, payload, decide=None, revision=None):
        _need(operation in ("prepare", "set", "planned", "arrival", "rows", "sheetArrival"))
        queued = operation == "sheetArrival"
        arrival = operation == "arrival" or queued
        choosing = operation == "rows" or queued
        screen = choosing and type(self._rows) is ScreenSource
        planning = operation == "planned" or arrival or choosing
        preparing = operation == "prepare"
        timeout_ms = payload["timeoutMs"]
        dispatch_ms = payload.get("dispatchWithinMs", timeout_ms)
        _need(self._p is not None and not self._busy and not self._dead)
        _need(type(timeout_ms) is int and type(dispatch_ms) is int
              and 1 <= dispatch_ms <= timeout_ms <= 1800000)
        if "choiceMemory" in self._init:
            _need(choosing)
        if self._always_ask:
            _need(screen and payload["reuseChoice"] is False and payload["allowLocal"] is False)
        teacher = self._teacher
        uploads = []
        if teacher:
            _need(screen and not teacher._busy)
            teacher._busy = True
        start = time.monotonic()
        self._busy = True
        arrived = source = None
        fired = attempted = retire = False
        sheet_reads = sheet_transfers = 0

        async def process():
            nonlocal fired, attempted, retire, sheet_reads, sheet_transfers
            visit = submitted_visit if choosing else self._visit()
            _need(type(visit) is int and 0 <= visit < 2**53 and visit >= self._last_visit)
            if arrival and visit == self._last_visit:
                _need(self._authority() == self._owner)
                return {"status": "handoff", "reason": "arrival-needs-new-visit", "route": "none"}
            new_visit = 0 <= self._last_visit < visit
            self._last_visit = visit
            active = True
            hold = None
            current = None
            producer = decision = goal = None
            epoch = payload.get("epoch")
            teacher_label = None
            sheet_png = None
            reviewed = False
            observed_grant = False
            task = selected_source = None
            if choosing and not queued:
                _need(self._authority() == self._owner)
                task = payload["task"] = json.loads(source)
                if task["revision"] <= self._row_revision:
                    return {"status": "handoff", "reason": "row-revision-reused", "route": "none"}
                self._row_revision = task["revision"]
                labels = {row["text"] for row in task.get("rows", [])}
                selected_source = None if screen else source

            revoked = False

            def guard(dispatch=False):
                # The concurrent planner may notice a transient change before
                # the capture loop. A later matching snapshot cannot undo it.
                nonlocal revoked
                _need(not revoked)
                revoked = True
                check(dispatch)
                revoked = False

            def check(dispatch):
                if planning and epoch is not None:
                    version = revision()
                    _need(type(version) is int and version == epoch)
                _need(active and not self._dead and self._authority() == self._owner)
                current_visit = self._visit()
                _need(type(current_visit) is int and current_visit == visit)
                if hold is not None:
                    _need(self._lease() is hold and not hold._revoked and hold._visit == visit)
                if choosing and source is not None:
                    _need(self._rows._read() == source)
                now = time.monotonic()
                _need((now - start) * 1000 < timeout_ms)
                if dispatch and (not arrival or arrived is not None):
                    _need((now - (arrived if arrival else start)) * 1000 < dispatch_ms)

            async def read_sheet():
                nonlocal sheet_reads
                guard(not fired)
                sheet_reads += 1
                png = await self._rows._capture()
                guard(not fired)
                _need(type(png) is bytes and 45 <= len(png) <= _MAX_PNG)
                return png

            async def receive_sheet(seq):
                nonlocal source, task, arrived
                reply = None
                try:
                    guard()
                    published = await decide()
                    if not active or self._dead:
                        return
                    if published is not None:
                        arrived = time.monotonic()
                        guard(True)
                        _need(type(published) is int and self._row_revision < published < 2**53)
                        source = self._rows._read()
                        current_task = json.loads(source)
                        _need(current_task["revision"] == published)
                        guard(True)
                        self._row_revision = published
                        task = reply = current_task
                except (Exception, asyncio.CancelledError):
                    reply = None
                if active and not self._dead:
                    await self._send({"seq": seq, "answer": reply})

            async def choose_row(seq):
                nonlocal teacher_label
                try:
                    guard(True)
                    reply = await self._rows._choose(json.loads(selected_source))
                    if type(reply) is str and reply in labels:
                        teacher_label = reply
                except (Exception, asyncio.CancelledError):
                    teacher_label = None
                if not active or self._dead:
                    return
                try:
                    guard(True)
                except Exception:
                    teacher_label = None
                await self._send({"seq": seq, "answer": teacher_label})

            async def plan(seq):
                nonlocal goal, epoch, arrived
                try:
                    guard()
                    value = await decide()
                    if arrival and value is not None:
                        arrived = time.monotonic()
                        _need(type(value) is dict and set(value) == {"text", "on", "revision"})
                        _need(type(value["revision"]) is int and 0 <= value["revision"] < 2**53)
                        epoch = value["revision"]
                        value = {"text": value["text"], "on": value["on"]}
                    if (type(value) is dict and set(value) == {"text", "on"}
                            and type(value["text"]) is str and 0 < len(value["text"]) <= 256
                            and type(value["on"]) is bool):
                        goal = {"text": value["text"], "on": value["on"]}
                except asyncio.CancelledError:
                    if not active:
                        return
                    goal = None
                except Exception:
                    goal = None
                if not active or self._dead:
                    return
                try:
                    guard()
                except Exception:
                    goal = None
                reply = {**goal, "revision": epoch} if arrival and goal is not None else goal
                await self._send({"seq": seq, "answer": reply})

            guard(True)
            if not arrival and new_visit and self._lease is not None and (self._always_ask or payload.get("allowLocal") is True):
                hold = self._lease()
                if hold is not None:
                    _need(type(hold) is PanelReservation)
                    hold._take(visit)
                    guard(True)
            await self._send({"op": operation, "visit": visit, "request": payload,
                              "reserved": hold is not None})
            try:
                while True:
                    msg = await self._receive()
                    guard()
                    if "result" in msg:
                        result = msg["result"]
                        retire = msg["retire"]
                        _need(type(retire) is bool)
                        if planning and result.get("status") in ("already", "changed"):
                            _need(goal is not None)
                        _need(type(result) is dict and msg["proposed"] is fired)
                        if preparing:
                            _need(not fired and result["status"] in {"prepared", "handoff", "inspect"})
                        else:
                            _need(result["status"] in {"already", "changed", "handoff", "inspect"})
                        if result["status"] != "inspect":
                            _need(fired == (result["status"] == "changed"))
                        return result
                    self._serial += 1
                    _need(msg["seq"] == self._serial)
                    kind, data = msg["kind"], msg["data"]
                    if preparing:
                        _need(kind in ("capture", "recognize"))
                    if kind == "sheetReady":
                        _need(queued and producer is None and data == {})
                        producer = asyncio.create_task(receive_sheet(self._serial))
                        continue
                    if queued and task is None:
                        _need(kind == "capture")
                    if kind == "goal":
                        _need(planning and not choosing and decision is None and data == {})
                        decision = asyncio.create_task(plan(self._serial))
                        continue
                    if kind == "sheetCapture":
                        _need(screen and data == {})
                        png = await read_sheet()
                        # Only the private pipe can reuse bytes. The host must
                        # always supply a fresh observation, even on a hit.
                        if png == sheet_png:
                            reply = {"unchanged": True, "version": task["revision"]}
                        else:
                            if sheet_png is None:
                                sheet_png = png
                            sheet_transfers += 1
                            reply = {"png": base64.b64encode(png).decode("ascii"),
                                     "version": task["revision"]}
                        await self._send({"seq": self._serial, "answer": reply})
                        continue
                    if kind in ("sheetUpload", "switchUpload"):
                        _need(teacher and screen and sheet_png is not None
                              and set(data) == {"png", "goal"})
                        guard(not fired)
                        image = base64.b64decode(data["png"], validate=True)
                        _need(45 <= len(image) <= _MAX_PNG)
                        if kind == "sheetUpload":
                            _need(not reviewed and not uploads and not fired and sheet_reads >= 2
                                  and data["goal"] == task["instruction"])
                            role = "sheet"
                        else:
                            _need(goal is not None and reviewed and observed_grant
                                  and data["goal"] == goal["text"] and current is not None)
                            observed_grant = False
                            role = "switch"
                        prior = sum(x["role"] == "switch" for x in uploads)
                        _need(role == "sheet" or prior < 2)
                        # Do not start a teacher state pair with only one
                        # grant left. Local reads can still bypass the pair.
                        cost = 2 if role == "switch" and not prior else 1
                        entry = {"role": role, "authorized": False, "reason": "budget"}
                        uploads.append(entry)
                        if teacher.remaining >= cost:
                            entry["reason"] = "denied"
                            allowed = await teacher._authorize(role, image, data["goal"])
                            guard(not fired)
                            if allowed is True:
                                if role == "sheet":
                                    _need(await read_sheet() == sheet_png)
                                else:
                                    live = await self._capture()
                                    _pack(live)
                                    _need(live == current)
                                guard(not fired)
                                _need(teacher.remaining >= cost)
                                teacher._grants += 1
                                entry.update(authorized=True, reason="granted")
                        await self._send({"seq": self._serial, "answer": entry["authorized"]})
                        continue
                    if kind == "sheetOCR":
                        _need(screen and sheet_png is not None and not reviewed
                              and self._rows._recognize is not None)
                        png = base64.b64decode(data["png"], validate=True)
                        _need(45 <= len(png) <= _MAX_PNG)
                        guard(True)
                        scan = await self._rows._recognize(png)
                        guard(True)
                        await self._send({"seq": self._serial, "answer": scan})
                        continue
                    if screen and kind in ("rowChoose", "rowApprove"):
                        _need(sheet_png is not None and sheet_reads >= 2 and type(data) is dict
                              and set(data) == ({"rows"} if kind == "rowChoose" else {"rows", "goal"}))
                        observed = RowSource._encode({**task, "rows": data["rows"]})
                        _need(selected_source is None or selected_source == observed)
                        selected_source = observed
                        labels = {row["text"] for row in data["rows"]}
                        data = data.get("goal", {})
                    if kind == "rowChoose":
                        _need(not teacher and choosing and decision is None and not reviewed and data == {})
                        decision = asyncio.create_task(choose_row(self._serial))
                        continue
                    if kind == "rowApprove":
                        guard(True)
                        _need(choosing and not reviewed and type(data) is dict
                              and set(data) == {"text", "on"} and data["text"] in labels
                              and data["on"] is task["on"]
                              and (decision is None or teacher_label == data["text"]))
                        reviewed = True
                        ok = await self._rows._approve(json.loads(selected_source), data.copy())
                        guard(True)
                        if ok is True:
                            goal = data.copy()
                        await self._send({"seq": self._serial, "answer": ok is True})
                        continue
                    if planning and kind in ("readState", "permit", "propose"):
                        _need(goal is not None)
                        if (arrival or choosing) and not fired:
                            guard(True)
                        if kind == "permit":
                            _need(data["intent"] == goal)
                    if kind == "capture":
                        current = await self._capture()
                        answer = _pack(current)
                    elif kind in {"recognize", "readState"}:
                        png = base64.b64decode(data["png"], validate=True)
                        _need(45 <= len(png) <= _MAX_PNG)
                        if kind == "recognize":
                            _need("macOCR" not in self._init)
                            answer = await self._recognize(png)
                        else:
                            _need(not teacher and data["text"] == (goal if planning else payload)["text"])
                            answer = await self._read(png, (goal if planning else payload)["text"])
                    elif kind == "permit":
                        answer = await self._permit(data)
                        if teacher:
                            observed_grant = (data.get("operation") == "observe" and type(answer) is dict
                                              and answer.get("allowed") is True
                                              and answer.get("allowObservation") is True)
                    elif kind == "propose":
                        guard(True)
                        _need(not attempted and current is not None and current[1] == data["version"])
                        point = data["action"]
                        _need(point["op"] == "click" and all(
                            type(point[k]) is int and point[k] >= 0 for k in ("x", "y")))
                        now = await self._capture()
                        _pack(now)
                        _need(now == current)
                        # The source may have changed during the round trip
                        # from Node's last recheck. Never dispatch from that gap.
                        if screen:
                            _need(sheet_png is not None and await read_sheet() == sheet_png)
                        guard(True)
                        attempted = True
                        in_act = True

                        def commit():
                            nonlocal fired
                            _need(in_act and not fired)
                            guard(True)
                            fired = True
                            return True

                        try:
                            after = await self._act(current, (point["x"], point["y"]), commit)
                        finally:
                            in_act = False
                        _need(fired)
                        answer = _pack(after)
                    else:
                        raise ValueError("unexpected switch event")
                    guard()
                    await self._send({"seq": self._serial, "answer": answer})
            finally:
                active = False
                for callback in (producer, decision):
                    if callback is not None:
                        if not callback.done():
                            callback.cancel()
                        callback.add_done_callback(lambda f: None if f.cancelled() else f.exception())

        try:
            if choosing:
                # Pin the visit now. A queued source is pinned on delivery,
                # an immediate source before yielding to the event loop.
                _need(self._authority() == self._owner)
                submitted_visit = self._visit()
                if not queued:
                    source = self._rows._read()
            result = await asyncio.wait_for(process(), timeout_ms / 1000)
            if result["status"] == "inspect" or retire:
                await self.close()
        except asyncio.CancelledError:
            await self.close()
            raise
        except Exception:
            await self.close()
            result = {"status": "inspect" if attempted else "handoff",
                      "reason": "bridge-unconfirmed" if attempted else "bridge-interrupted",
                      "stage": "closed"}
        finally:
            self._busy = False
            if teacher:
                teacher._busy = False
        end = time.monotonic()
        if teacher:
            result = {**result, "uploads": uploads, "remaining": teacher.remaining}
        if screen:
            result = {**result, "sourceCaptures": sheet_reads, "sourceTransfers": sheet_transfers}
        if arrival and arrived is not None:
            result = {**result, "arrivalMs": (arrived - start) * 1000,
                      "afterArrivalMs": (end - arrived) * 1000}
        return {**result, "dispatched": fired, "closed": self._dead,
                "wallMs": (end - start) * 1000}
