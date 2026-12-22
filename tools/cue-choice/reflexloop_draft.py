"""Async Playwright bridge for trusted, reversible HTML draft checkboxes.

Python retains the page and executes the shared renderer directly. The
private Node child keeps session memory. No remote browser port is needed.
"""
import asyncio
import base64
import contextlib
import hashlib
import json
import os
import re
import time
from pathlib import Path
from weakref import WeakSet

__all__ = ["DraftSession", "DeepSeekTarget", "check_deepseek"]
_ROOT = Path(__file__).resolve().parent
_LIMIT = 12 * 1024 * 1024
_HELD = WeakSet()
_CALL = "(fn, data) => fn(data)"


def _check(condition):
    if not condition:
        raise ValueError("invalid or stale draft request")


def _text(value):
    return type(value) is str and 0 < len(value) <= 256 and value.strip() == value


def _storage_options(storage):
    options = None
    if storage is not None:
        _check(type(storage) is dict and set(storage) <= {
            "directory", "domain", "retain_evidence", "retention_ms"})
        directory = storage.get("directory")
        retention = storage.get("retention_ms", 86400000)
        _check(storage.get("retain_evidence") is True and _text(storage.get("domain"))
               and type(directory) is str and os.path.isabs(directory)
               and os.path.normpath(directory) == directory and directory.strip("/")
               and type(retention) is int and 1000 <= retention <= 2592000000)
        options = dict(directory=directory, domain=storage["domain"],
                       retentionMs=retention, retainEvidence=True)
    return options


def _renderer():
    source = (_ROOT / "playwright" / "draft-dom.cjs").read_text(encoding="utf-8")
    suffix = "\nmodule.exports=install;\n"
    _check(source.endswith(suffix))
    return "(" + source.removesuffix(suffix) + "\n)"


def _environment():
    return {k: os.environ[k] for k in ("PATH", "HOME", "TMPDIR", "TEMP", "TMP",
            "SystemRoot", "LANG", "LC_ALL") if k in os.environ}


async def check_deepseek(*, node="node"):
    """Local CLI profile check only. No page, screenshot or model request."""
    proc = await asyncio.create_subprocess_exec(
        node, str(_ROOT / "draft-port.cjs"), env=_environment(),
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL, limit=4096)
    try:
        out, _ = await asyncio.wait_for(proc.communicate(b'{"op":"check"}\n'), 15)
        _check(proc.returncode == 0 and len(out) <= 4096)
        msg = json.loads(out)
        if msg.get("error") in ("harness-unavailable", "harness-isolation"):
            raise RuntimeError(msg["error"])
        _check(set(msg["profile"]) == {"provider", "model", "version", "profile"})
        return msg["profile"]
    finally:
        if proc.returncode is None:
            with contextlib.suppress(ProcessLookupError):
                proc.kill()
            await proc.wait()


class _DecisionBudget:
    """Single-event-loop budget shared across records of a single target."""
    def __init__(self, max_calls, authorize):
        _check(callable(authorize) and type(max_calls) is int and 0 < max_calls <= 1000000)
        self._limit = max_calls
        self._authorize = authorize
        self._grants = 0

    def _reserve(self):
        # No await between the final check and increment on this event loop.
        if self.remaining <= 0:
            return False
        self._grants += 1
        return True

    @property
    def remaining(self):
        return self._limit - self._grants

    @property
    def grants(self):
        return self._grants


class DeepSeekTarget(_DecisionBudget):
    """Shared grant budget for the macOS Harness. One event loop only.

    authorize_upload(png, goal) must affirm the exact crop and goal.
    A granted call counts even if cancelled, failed or refused later.
    """

    def __init__(self, *, max_calls, authorize_upload, allow_upload=False):
        _check(allow_upload is True)
        super().__init__(max_calls, authorize_upload)


class DraftSession:
    """One session per account and workflow. Close on any policy change.

    authority() returns a stable, non-secret owner identifier synchronously.
    decide(task) or decide_from_image(png, goal) is an async teacher.
    approve(task, goal, mapping) is an async independent owner policy.
    In agent_owns_input mode agent_step(instruction, on) executes one
    already authorized draft selection. verify_observed(task, goal, mapping)
    checks it after the fact. approve still gates every local proposal.
    """

    def __init__(self, *, scope, authority, approve, decide=None,
                 decide_from_image=None, deepseek=None, reversible_draft=False,
                 allow_screenshots=False, storage=None, node="node",
                 agent_step=None, verify_observed=None, agent_owns_input=False, radio_group=None,
                 relative_choice=False, record_route=None):
        _check(record_route is None or (type(record_route) is str and 0 < len(record_route) <= 512
                                       and record_route.count("{id}") == 1))
        self._route = record_route
        self._segments = None
        self._infer_pages = False
        self._menu_enabled = False
        self._pixels_only = False
        self._transfer_enabled = False
        _check(radio_group is None or _text(radio_group))
        _check(type(relative_choice) is bool and (not relative_choice or radio_group is not None))
        self._relative = relative_choice
        self._radio = radio_group
        self._watch = agent_step is not None
        if self._watch:
            _check(agent_owns_input is True and callable(agent_step) and callable(verify_observed)
                   and decide is None and decide_from_image is None and deepseek is None)
        else:
            _check(agent_owns_input is False and verify_observed is None)
        self._step, self._verify = agent_step, verify_observed
        _check(deepseek is None or (type(deepseek) is DeepSeekTarget and
                                   decide is None and decide_from_image is None))
        self._deepseek = deepseek
        self._visual = decide_from_image is not None or deepseek is not None
        _check(reversible_draft is True and _text(scope) and callable(authority)
               and callable(approve) and allow_screenshots is self._visual)
        if not deepseek and not self._watch:
            _check((decide is None and callable(decide_from_image)) if self._visual
                   else callable(decide))
        self._scope, self._authority, self._approve = scope, authority, approve
        self._teacher = decide_from_image if self._visual else decide
        self._storage = _storage_options(storage)
        self._routine_store = None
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
        env = _environment()
        self._p = await asyncio.create_subprocess_exec(
            self._node, str(_ROOT / "draft-port.cjs"), env=env,
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL, limit=_LIMIT)
        try:
            init = {"op": "open", "scope": self._scope, "visual": self._visual}
            if self._route is not None:
                init["recordRoute"] = self._route
                if self._infer_pages:
                    init["discoverPages"] = True
                    if self._transfer_enabled:
                        init["transfer"] = True
                elif self._segments is not None:
                    init["recordSegments"] = list(self._segments.items())
            if self._radio is not None:
                init["radioGroup"] = self._radio
                init["relativeChoice"] = self._relative
            if self._watch:
                init["watchAgent"] = True
            if self._deepseek:
                init.update(deepseek=True, allowUpload=True)
                if self._menu_enabled:
                    init["visualMenu"] = True
                    if self._pixels_only:
                        init["pixelsOnly"] = True
            if self._storage:
                channel = "python-deepseek-target-v1" if self._deepseek else "python-draft-v1"
                if self._watch:
                    channel = "python-observe-step-v1"
                keys = [channel, self._owner, self._storage["domain"]]
                if self._radio is not None:
                    keys.extend(["radio", self._radio])
                if self._relative:
                    keys.append("relative-v1")
                binding = json.dumps(keys,
                                     ensure_ascii=False, separators=(",", ":")).encode("utf-8")
                init["storage"] = {**self._storage, "domain": hashlib.sha256(binding).hexdigest()}
            if self._routine_store:
                keys = [self._owner, self._scope, self._routine_store["domain"], self._route,
                        self._watch, self._visual, bool(self._deepseek), self._routine_binding]
                binding = json.dumps(keys, separators=(",", ":")).encode()
                init["routineStore"] = {**self._routine_store, "domain": hashlib.sha256(binding).hexdigest()}
            await self._send(init)
            _check(await asyncio.wait_for(self._receive(), 10) == {"ready": True})
        except BaseException:
            await self._retire()
            raise
        return self

    async def _menu_target(self, image, prompt, grant):
        """One isolated label request, inside a live routine or pixel-only port."""
        _check(self._menu_enabled and self._deepseek and self._busy and not self._closed)
        frame = dict(png=base64.b64encode(image).decode("ascii"), goal=prompt)
        try:
            await self._send({"op": "menu", **frame})
            msg = await self._receive()
            authorized = False
            if msg.get("kind") == "upload":
                self._seq += 1
                # The local adapter verifies identical pixels and strips metadata.
                # The policy must see the exact normalized bytes about to leave.
                data = msg["data"]
                _check(msg == dict(kind="upload", seq=self._seq, data=dict(
                    png=data["png"], goal=prompt, width=int.from_bytes(image[16:20], "big"),
                    height=int.from_bytes(image[20:24], "big"))))
                outgoing = base64.b64decode(data["png"], validate=True)
                _check(57 <= len(outgoing) <= 8*1024*1024 and outgoing[16:24] == image[16:24])
                authorized = await grant(outgoing)
                await self._send({"seq": self._seq, "answer": authorized})
                msg = await self._receive()
            outcome = msg.get("outcome")
            _check(outcome in ("select", "stop", "denied", "failed") and "menu" in msg)
            if outcome in ("select", "stop"):
                _check(authorized and msg["menu"]["op"] == outcome)
            elif outcome == "denied":
                _check(not authorized and msg["menu"] == {"op": "stop"})
            else:
                _check(msg["menu"] is None and re.fullmatch(
                    r"(?:harness-[a-z-]+|bad-frame)", msg["reason"]))
            return msg
        except BaseException:
            # A pending grant or a late answer must never serve a later step.
            await self._retire()
            raise

    async def _retire(self):
        self._closed = True
        if self._p is not None:
            self._p.stdin.close()
            if self._deepseek and not self._routine_store and self._p.returncode is None:
                with contextlib.suppress(ProcessLookupError):
                    self._p.terminate()
            if (self._storage or self._routine_store or self._deepseek) and self._p.returncode is None:
                # EOF lets a worker release the journal and mark an
                # unfinished operation for independent inspection.
                with contextlib.suppress(asyncio.TimeoutError):
                    await asyncio.wait_for(self._p.stdout.read(), 2)
            if self._p.returncode is None:
                with contextlib.suppress(ProcessLookupError):
                    self._p.kill()
            await self._p.wait()

    async def _transaction(self, op, **payload):
        _check(self._routine_store and self._busy and not self._closed)
        try:
            await self._send(dict(op="routine-" + op, **payload))
            return await asyncio.wait_for(self._receive(), 10)
        except BaseException:
            await self._retire()
            raise

    async def erase_memory(self):
        """Explicitly erase this owner's sealed history and key while idle."""
        _check(self._storage and self._p and not self._busy and not self._closed
               and self._authority() == self._owner)
        self._busy = True
        try:
            await self._send({"op": "erase"})
            _check(await asyncio.wait_for(self._receive(), 10) == {"erased": True})
        except BaseException:
            await self._retire()
            raise
        finally:
            self._busy = False

    async def close(self):
        _check(not self._busy)
        await self._retire()

    async def __aexit__(self, *_):
        await self.close()

    async def run(self, page, *, instruction, on, caption=None, reuse_choice=False,
                  dispatch_within_ms=30000, record_id=None):
        """Bind the owner's current page for one request. No automatic retries."""
        return await self._run_one(page, instruction=instruction, on=on, caption=caption,
                                   reuse_choice=reuse_choice, dispatch_within_ms=dispatch_within_ms,
                                   record_id=record_id)

    async def _run_one(self, page, *, instruction, on, caption, reuse_choice,
                       dispatch_within_ms, record_id, bundle=None, transfer_route=None, transfer_columns=None,
                       agreement=None):
        _check(self._p is not None and not self._closed)
        if bundle is None:
            _check(not self._busy and page not in _HELD)
        else:
            _check(self._busy and page in _HELD and self._radio is None and self._storage is None)
        _check(self._radio is None or on is True)
        _check(record_id is None if self._route is None else _text(record_id))
        expected = None if self._route is None else self._route.replace("{id}", record_id)
        title = instruction if caption is None else caption
        if self._segments is not None:
            _check(bundle is not None and title in self._segments)
            expected += "/" + self._segments[title]
        if agreement is not None:
            _check(transfer_columns is None and transfer_route is not None)
            transfer_columns = agreement.witness
        _check(transfer_columns is None or transfer_route is not None)
        if transfer_route is not None:
            _check(self._transfer_enabled and self._infer_pages and bundle is not None and reuse_choice)
            expected = transfer_route.replace("{id}", record_id)
        _check(_text(instruction) and _text(title) and type(on) is bool
               and type(reuse_choice) is bool and type(dispatch_within_ms) is int
               and 1 <= dispatch_within_ms <= 1800000)
        start = time.monotonic()
        deadline = start + dispatch_within_ms / 1000
        handle = grant = None
        attempted = changed = confirmed = asked = approved = False
        begun = stopped = uploaded = False
        armed = external = False
        observed = previous_selection = None
        commit = None
        captures = 0
        preflight, stale = 0, False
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

        def validate(r):
            _check(r["status"] in ("changed", "already", "inspect", "handoff"))
            if r["status"] in ("changed", "already"):
                _check(confirmed and approved and r["dispatched"] is changed
                       and changed == (r["status"] == "changed"))
            if r["status"] == "handoff":
                _check(not changed and r["dispatched"] is False)

        async def process():
            nonlocal preflight, stale, commit, uploaded, armed, external, observed, previous_selection
            nonlocal handle, grant, attempted, changed, confirmed, asked, approved, begun, captures, stopped
            guard()
            options = {"discover": True, "visual": self._visual}
            if self._radio is not None:
                options["radioGroup"] = self._radio
            handle = bundle if bundle is not None else await page.evaluate_handle(self._source, options)
            guard()
            remaining = int((deadline - time.monotonic()) * 1000)
            if remaining <= 0:
                raise asyncio.TimeoutError
            await self._send({"op": "visit", "instruction": instruction, "caption": title,
                              **({"recordId": record_id} if expected else {}),
                              **({"segment": self._segments[title]} if self._infer_pages else {}),
                              **({"transferRoute": transfer_route} if transfer_route is not None else {}),
                              **({"transferColumns": transfer_columns} if transfer_columns is not None else {}),
                              "available": transfer_route is None and self._deepseek is not None and self._deepseek.remaining > 0,
                              "on": on, "reuseChoice": reuse_choice, "dispatchWithinMs": remaining})
            while True:
                msg = await self._receive()
                guard(False)
                if set(msg) == {"result"}:
                    r = msg["result"]
                    validate(r)
                    if self._storage and r["status"] in ("already", "changed"):
                        _check(commit == (r["status"], r["dispatched"]) and
                               r["storage"]["blocked"] is False and r["storage"]["saved"] >= 1)
                    return r
                self._seq += 1
                _check(set(msg) == {"kind", "seq", "data"} and msg["seq"] == self._seq)
                kind, data = msg["kind"], msg["data"]
                _check(type(data) is dict)
                if transfer_route is not None:
                    _check(kind in ("dom", "approve"))
                    if kind == "dom":
                        _check(data.get("op") not in ("arm", "observed"))
                if kind == "commit":
                    _check(self._storage and commit is None and set(data) == {"status", "dispatched"})
                    validate(data)
                    commit = (data["status"], data["dispatched"])
                    answer = True
                elif commit is not None:
                    raise ValueError("unexpected request after commit")
                elif kind == "dom":
                    op = data["op"]
                    _check(op in ("begin", "checkpoint", "activate", "confirm", "stop") or
                           self._watch and op in ("arm", "observed"))
                    guard(op not in ("stop", "confirm"))
                    if op == "begin":
                        _check(not begun and data["instruction"] == title and data.get("expectedHref") == expected)
                    elif op == "checkpoint":
                        _check(begun and self._visual and not attempted)
                    elif op == "arm":
                        _check(begun and not armed and not attempted and not approved and data["on"] is on)
                        data["limit"] = min(data["limit"], (deadline - time.monotonic()) * 1000)
                    elif op == "observed":
                        _check(armed and external and attempted and observed is None and not approved)
                    elif op == "activate":
                        _check(not armed and not external and begun and not attempted and grant == data["text"]
                               and data["on"] is on and approved)
                        data["limit"] = min(data["limit"], (deadline - time.monotonic()) * 1000)
                        guard()
                        attempted = True
                    elif op == "confirm":
                        _check(attempted and approved and not confirmed)
                    if op == "stop" and (confirmed or stopped):
                        answer = {"ok": True}
                    else:
                        answer = await handle.evaluate(_CALL, data)
                    if op == "begin":
                        begun = answer["ok"] is True
                        if begun and expected:
                            _check(answer["href"] == expected)
                        if begun and self._radio is not None:
                            previous_selection = answer["previousSelection"]
                            _check(_text(previous_selection) and answer["mapping"]["radioGroup"] == self._radio)
                    elif op == "arm":
                        armed = answer["ok"] is True
                    elif op == "observed" and answer["ok"] is True:
                        observed = answer["text"]
                        _check(_text(observed))
                        changed = True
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
                elif kind == "upload":
                    guard()
                    _check(self._deepseek and begun and captures == 1 and not asked and not attempted
                           and set(data) == {"width", "height", "goal", "png"})
                    asked = True
                    image = base64.b64decode(data["png"], validate=True)
                    _check(45 <= len(image) <= 8 * 1024 * 1024 and type(data["goal"]) is str)
                    target = self._deepseek
                    answer = False
                    if target.remaining and await consult(target._authorize, image, data["goal"]) is True:
                        if self._menu_enabled:
                            # The owner may take seconds to authorize. Check both
                            # the document and its local viewport again before use.
                            preflight += 1
                            current = await page.screenshot(type="png", full_page=False,
                                                            scale="css", caret="initial")
                            state = await handle.evaluate(_CALL, {"op":"checkpoint"})
                            stale = current != raw or state.get("ok") is not True
                        guard()
                        if not stale:
                            uploaded = answer = target._reserve()
                elif kind == "agentStep":
                    _check(self._watch and armed and not attempted and not asked and not approved
                           and data == {"instruction": instruction, "on": on})
                    guard()
                    attempted = external = asked = True
                    # An external action is never submitted a second time.
                    # Ignore reported labels. Only the renderer can identify it.
                    await consult(self._step, instruction, on)
                    answer = True
                elif kind in ("image", "decide"):
                    guard()
                    _check(self._deepseek is None and not self._watch)
                    _check(begun and not asked and not attempted and (kind == "image") == self._visual)
                    asked = True
                    if self._visual:
                        _check(captures == 1 and set(data) == {"width", "height", "goal", "png"})
                        image = base64.b64decode(data["png"], validate=True)
                        answer = await consult(self._teacher, image, data["goal"])
                    else:
                        _check(data["instruction"] == instruction and data["on"] is on)
                        if self._relative:
                            _check(previous_selection is not None and data["previousSelection"] == previous_selection)
                        answer = await consult(self._teacher, data)
                elif kind in ("approve", "verifyObserved"):
                    guard()
                    _check(begun and not approved and (asked or reuse_choice))
                    if kind == "verifyObserved":
                        _check(self._watch and external and attempted and changed and observed is not None
                               and data["goal"]["text"] == observed)
                    else:
                        _check(not attempted and not armed and not external)
                    if self._deepseek and asked:
                        _check(uploaded and captures == 2)
                    task, goal = data["task"], data["goal"]
                    _check(task["instruction"] == instruction and task["on"] is on and goal["on"] is on)
                    text = goal["text"]
                    _check(_text(text) and sum(r["text"] == text for r in task["rows"]) == 1)
                    if self._radio is not None:
                        _check(data["mapping"]["radioGroup"] == self._radio
                               and data["mapping"]["previousSelection"] == previous_selection
                               and sum(r["text"] == previous_selection for r in task["rows"]) == 1)
                    if self._relative:
                        _check(task["previousSelection"] == previous_selection)
                    _check(data["mapping"].get("recordId") == record_id)
                    if transfer_route is not None:
                        _check(data["mapping"]["transferURL"] == expected)
                        if transfer_columns is not None:
                            _check(data["mapping"]["sourceColumns"] == list(map(list, transfer_columns)))
                        if agreement is not None:
                            # Require the original learned JS rule to independently
                            # return the same row on the live target before any grant.
                            _check(text == agreement.selected)
                            del data["mapping"]["sourceColumns"]
                            data["mapping"]["columnGroups"] = agreement.groups
                    callback = self._verify if external else self._approve
                    answer = await consult(callback, task, goal, data["mapping"]) is True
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
                if handle is not None and bundle is None:
                    if not (confirmed or stopped):
                        with contextlib.suppress(Exception):
                            await asyncio.wait_for(handle.evaluate(_CALL, {"op": "stop"}), 2)
                    with contextlib.suppress(Exception):
                        await asyncio.wait_for(handle.dispose(), 2)
            finally:
                if bundle is None:
                    self._busy = False
                    _HELD.discard(page)
        if self._watch:
            result["executor"] = "agent" if external else "local" if attempted else "none"
        if self._deepseek:
            result["upload"] = {"authorized": uploaded, "remaining": self._deepseek.remaining}
            if self._menu_enabled:
                result["upload"]["preflightCaptures"] = preflight
                if stale and result["status"] == "handoff":
                    result["reason"] = "draft-image-changed"
                    result["harness"] = {"outcome":"stale"}
        result["hostMs"] = (time.monotonic() - start) * 1000
        return result


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description="Check the local DeepSeek CLI profile without a model call")
    parser.add_argument("--check-deepseek", action="store_true", required=True)
    parser.parse_args()
    print(json.dumps(asyncio.run(check_deepseek())))
