"""Async Playwright bridge for trusted, reversible HTML draft checkboxes.

Python retains the page and executes the shared renderer directly. The
private Node child keeps session memory. No remote browser port is needed.
"""
import asyncio
import base64
import contextlib
import json
import os
import time
from pathlib import Path
from weakref import WeakSet

__all__ = ["DraftSession"]
_ROOT = Path(__file__).resolve().parent
_LIMIT = 12 * 1024 * 1024
_HELD = WeakSet()
_CALL = "(fn, data) => fn(data)"


def _check(condition):
    if not condition:
        raise ValueError("invalid or stale draft request")


def _text(value):
    return type(value) is str and 0 < len(value) <= 256 and value.strip() == value


def _renderer():
    source = (_ROOT / "playwright" / "draft-dom.cjs").read_text(encoding="utf-8")
    suffix = "\nmodule.exports=install;\n"
    _check(source.endswith(suffix))
    return "(" + source.removesuffix(suffix) + "\n)"


class DraftSession:
    """One session per account and workflow. Close on any policy change.

    authority() returns a stable, non-secret owner identifier synchronously.
    decide(task) or decide_from_image(png, goal) is an async teacher.
    approve(task, goal, mapping) is an async independent owner policy.
    """

    def __init__(self, *, scope, authority, approve, decide=None,
                 decide_from_image=None, reversible_draft=False,
                 allow_screenshots=False, node="node"):
        self._visual = decide_from_image is not None
        _check(reversible_draft is True and _text(scope) and callable(authority)
               and callable(approve) and allow_screenshots is self._visual)
        _check((decide is None and callable(decide_from_image)) if self._visual
               else callable(decide))
        self._scope, self._authority, self._approve = scope, authority, approve
        self._teacher = decide_from_image if self._visual else decide
        self._node = node
        self._p = self._owner = None
        self._busy = self._closed = False
        self._seq = 0

    async def _send(self, message):
        line = json.dumps(message, ensure_ascii=False, allow_nan=False,
                          separators=(",", ":")).encode("utf-8") + b"\n"
        _check(len(line) <= _LIMIT)
        self._p.stdin.write(line)
        await self._p.stdin.drain()

    async def _receive(self):
        line = await self._p.stdout.readline()
        _check(line.endswith(b"\n") and len(line) <= _LIMIT)
        value = json.loads(line)
        _check(type(value) is dict)
        return value

    async def __aenter__(self):
        _check(self._p is None and not self._closed)
        self._owner = self._authority()
        _check(_text(self._owner))
        self._source = _renderer()
        env = {k: os.environ[k] for k in ("PATH", "HOME", "TMPDIR", "TEMP", "TMP",
               "SystemRoot", "LANG", "LC_ALL") if k in os.environ}
        self._p = await asyncio.create_subprocess_exec(
            self._node, str(_ROOT / "draft-port.cjs"), env=env,
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL, limit=_LIMIT)
        try:
            await self._send({"op": "open", "scope": self._scope, "visual": self._visual})
            _check(await asyncio.wait_for(self._receive(), 10) == {"ready": True})
        except BaseException:
            await self._retire()
            raise
        return self

    async def _retire(self):
        self._closed = True
        if self._p is not None:
            self._p.stdin.close()
            if self._p.returncode is None:
                with contextlib.suppress(ProcessLookupError):
                    self._p.kill()
            await self._p.wait()

    async def close(self):
        _check(not self._busy)
        await self._retire()

    async def __aexit__(self, *_):
        await self.close()

    async def run(self, page, *, instruction, on, caption=None, reuse_choice=False,
                  dispatch_within_ms=30000):
        """Bind the owner's current page for one request. No automatic retries."""
        _check(self._p is not None and not self._closed and not self._busy and page not in _HELD)
        title = instruction if caption is None else caption
        _check(_text(instruction) and _text(title) and type(on) is bool
               and type(reuse_choice) is bool and type(dispatch_within_ms) is int
               and 1 <= dispatch_within_ms <= 1800000)
        start = time.monotonic()
        deadline = start + dispatch_within_ms / 1000
        handle = grant = None
        attempted = changed = confirmed = asked = approved = False
        begun = stopped = False
        captures = 0
        self._busy = True
        _HELD.add(page)

        def guard(dispatch=True):
            _check(not self._closed and self._authority() == self._owner)
            if dispatch and time.monotonic() >= deadline:
                raise asyncio.TimeoutError

        async def consult(callback, *args):
            # Separate owner-supplied work from the only task that can
            # dispatch. A callback swallowing cancellation gets no reply path.
            guard()
            job = asyncio.ensure_future(callback(*args))
            try:
                done, _ = await asyncio.wait({job}, timeout=max(0, deadline-time.monotonic()))
                if not done:
                    raise asyncio.TimeoutError
                guard()
                return job.result()
            finally:
                if not job.done():
                    job.cancel()
                job.add_done_callback(lambda f: None if f.cancelled() else f.exception())

        async def process():
            nonlocal handle, grant, attempted, changed, confirmed, asked, approved, begun, captures, stopped
            guard()
            handle = await page.evaluate_handle(self._source,
                                                {"discover": True, "visual": self._visual})
            guard()
            remaining = int((deadline - time.monotonic()) * 1000)
            if remaining <= 0:
                raise asyncio.TimeoutError
            await self._send({"op": "visit", "instruction": instruction, "caption": title,
                              "on": on, "reuseChoice": reuse_choice, "dispatchWithinMs": remaining})
            while True:
                msg = await self._receive()
                guard(False)
                if set(msg) == {"result"}:
                    r = msg["result"]
                    _check(r["status"] in ("changed", "already", "inspect", "handoff"))
                    if r["status"] in ("changed", "already"):
                        _check(confirmed and approved and r["dispatched"] is changed
                               and changed == (r["status"] == "changed"))
                    if r["status"] == "handoff":
                        _check(not changed and r["dispatched"] is False)
                    return r
                self._seq += 1
                _check(set(msg) == {"kind", "seq", "data"} and msg["seq"] == self._seq)
                kind, data = msg["kind"], msg["data"]
                _check(type(data) is dict)
                if kind == "dom":
                    op = data["op"]
                    _check(op in ("begin", "checkpoint", "activate", "confirm", "stop"))
                    guard(op not in ("stop", "confirm"))
                    if op == "begin":
                        _check(not begun and data["instruction"] == title)
                    elif op == "checkpoint":
                        _check(begun and self._visual and not attempted)
                    elif op == "activate":
                        _check(begun and not attempted and grant == data["text"]
                               and data["on"] is on and approved)
                        data["limit"] = min(data["limit"], (deadline - time.monotonic()) * 1000)
                        guard()
                        attempted = True
                    elif op == "confirm":
                        _check(attempted and not confirmed)
                    if op == "stop" and (confirmed or stopped):
                        answer = {"ok": True}
                    else:
                        answer = await handle.evaluate(_CALL, data)
                    if op == "begin":
                        begun = answer["ok"] is True
                    elif op == "activate":
                        changed = answer["clicked"] is True
                    elif op == "confirm":
                        confirmed = answer["ok"] is True
                    elif op == "stop":
                        stopped = answer["ok"] is True
                elif kind == "capture":
                    guard()
                    _check(self._visual and begun and captures < 2 and not attempted)
                    captures += 1
                    raw = await page.screenshot(type="png", full_page=False,
                                                scale="css", caret="initial")
                    _check(len(raw) <= 8 * 1024 * 1024)
                    answer = base64.b64encode(raw).decode("ascii")
                elif kind in ("image", "decide"):
                    guard()
                    _check(begun and not asked and not attempted and (kind == "image") == self._visual)
                    asked = True
                    if self._visual:
                        _check(captures == 1 and set(data) == {"width", "height", "goal", "png"})
                        image = base64.b64decode(data["png"], validate=True)
                        answer = await consult(self._teacher, image, data["goal"])
                    else:
                        _check(data["instruction"] == instruction and data["on"] is on)
                        answer = await consult(self._teacher, data)
                elif kind == "approve":
                    guard()
                    _check(begun and not approved and not attempted and (asked or reuse_choice))
                    task, goal = data["task"], data["goal"]
                    _check(task["instruction"] == instruction and task["on"] is on and goal["on"] is on)
                    text = goal["text"]
                    _check(_text(text) and sum(r["text"] == text for r in task["rows"]) == 1)
                    answer = await consult(self._approve, task, goal, data["mapping"]) is True
                    if answer:
                        grant, approved = text, True
                else:
                    raise ValueError("unexpected draft request")
                guard(False)
                await self._send({"seq": self._seq, "answer": answer})

        try:
            result = await asyncio.wait_for(process(), timeout=dispatch_within_ms / 1000 + 1)
            if result["status"] == "inspect":
                await self._retire()
        except BaseException as exc:
            await self._retire()
            if not isinstance(exc, Exception):
                raise
            result = {"status": "inspect" if attempted else "handoff",
                      "dispatched": None if attempted else False, "retired": True,
                      "reason": "dispatch-expired" if isinstance(exc, asyncio.TimeoutError)
                      else "draft-bridge-stopped"}
        finally:
            try:
                if handle is not None:
                    if not (confirmed or stopped):
                        with contextlib.suppress(Exception):
                            await asyncio.wait_for(handle.evaluate(_CALL, {"op": "stop"}), 2)
                    with contextlib.suppress(Exception):
                        await asyncio.wait_for(handle.dispose(), 2)
            finally:
                self._busy = False
                _HELD.discard(page)
        result["hostMs"] = (time.monotonic() - start) * 1000
        return result
