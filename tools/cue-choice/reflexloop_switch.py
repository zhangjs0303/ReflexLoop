"""Python 3.10+ bridge to one in-memory ReflexLoop switch pilot.

The owner must provide an exclusive, isolated, reversible setting surface.
No background mouse hook, screenshot API or online service is installed.
"""
import asyncio
import base64
import contextlib
import json
import os
import sys
import time
from pathlib import Path

__all__ = ["SwitchSession", "PanelReservation"]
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
    permit(request_dict) -> a grant or denial
    act(before, point, commit) -> (new_png_bytes, new_version)
    act must call commit() synchronously exactly once, after a final
    host-local identity check and immediately before the input event.
    """

    def __init__(self, *, authority, visit, capture, recognize=None, mac_ocr=None, read_state,
                 permit, act, exclusive_reversible=False, edge_tolerance=False, return_lease=None,
                 learn_from_peers=False, pixel_labels=False, memory=None, node="node"):
        _need(exclusive_reversible is True and type(edge_tolerance) is bool
              and type(learn_from_peers) is bool and type(pixel_labels) is bool)
        if mac_ocr is None:
            _need(callable(recognize))
        else:
            _need(sys.platform == "darwin" and type(mac_ocr) is str
                  and mac_ocr in ("auto", "en-US") and pixel_labels and recognize is None)
        _need(return_lease is None or callable(return_lease))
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
        if mac_ocr is not None:
            self._init["macOCR"] = mac_ocr
        if memory is not None:
            _need(type(memory) is dict and memory.get("retainCrops") is True)
            self._init["memory"] = memory.copy()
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
        """Explicitly retain a promoted visual template. Ordinary close never saves."""
        _need(not self._busy and not self._dead and self._p is not None and "memory" in self._init)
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
            if "macOCR" in self._init and proc.returncode is None:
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

    async def _request(self, operation, payload, decide=None, revision=None):
        _need(operation in ("prepare", "set", "planned"))
        planning = operation == "planned"
        preparing = operation == "prepare"
        timeout_ms = payload["timeoutMs"]
        dispatch_ms = payload.get("dispatchWithinMs", timeout_ms)
        _need(self._p is not None and not self._busy and not self._dead)
        _need(type(timeout_ms) is int and type(dispatch_ms) is int
              and 1 <= dispatch_ms <= timeout_ms <= 1800000)
        start = time.monotonic()
        self._busy = True
        fired = attempted = retire = False

        async def process():
            nonlocal fired, attempted, retire
            visit = self._visit()
            _need(type(visit) is int and 0 <= visit < 2**53 and visit >= self._last_visit)
            new_visit = 0 <= self._last_visit < visit
            self._last_visit = visit
            active = True
            hold = None
            current = None
            decision = goal = None

            def guard(dispatch=False):
                if planning:
                    version = revision()
                    _need(type(version) is int and version == payload["epoch"])
                _need(active and not self._dead and self._authority() == self._owner)
                current_visit = self._visit()
                _need(type(current_visit) is int and current_visit == visit)
                if hold is not None:
                    _need(self._lease() is hold and not hold._revoked and hold._visit == visit)
                _need((time.monotonic() - start) * 1000 < (dispatch_ms if dispatch else timeout_ms))

            async def plan(seq):
                nonlocal goal
                try:
                    value = await decide()
                    if (type(value) is dict and set(value) == {"text", "on"}
                            and type(value["text"]) is str and 0 < len(value["text"]) <= 256
                            and type(value["on"]) is bool):
                        goal = {"text": value["text"], "on": value["on"]}
                except Exception:
                    goal = None
                if not active or self._dead:
                    return
                try:
                    guard()
                except Exception:
                    goal = None
                await self._send({"seq": seq, "answer": goal})

            guard(True)
            if new_visit and self._lease is not None and payload.get("allowLocal") is True:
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
                    if kind == "goal":
                        _need(planning and decision is None and data == {})
                        decision = asyncio.create_task(plan(self._serial))
                        continue
                    if planning and kind in ("readState", "permit", "propose"):
                        _need(goal is not None)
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
                            _need(data["text"] == (goal if planning else payload)["text"])
                            answer = await self._read(png, (goal if planning else payload)["text"])
                    elif kind == "permit":
                        answer = await self._permit(data)
                    elif kind == "propose":
                        guard(True)
                        _need(not attempted and current is not None and current[1] == data["version"])
                        point = data["action"]
                        _need(point["op"] == "click" and all(
                            type(point[k]) is int and point[k] >= 0 for k in ("x", "y")))
                        now = await self._capture()
                        _pack(now)
                        _need(now == current)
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
                if decision is not None:
                    if not decision.done():
                        decision.cancel()
                    decision.add_done_callback(lambda f: None if f.cancelled() else f.exception())

        try:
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
        return {**result, "dispatched": fired, "closed": self._dead,
                "wallMs": (time.monotonic() - start) * 1000}
