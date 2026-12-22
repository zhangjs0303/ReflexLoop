"""Learn an ordering over an owner's unordered set of reversible draft steps."""
import asyncio
import contextlib
import hashlib
import json
import re
import time
from types import MappingProxyType

from reflexloop_draft import DraftSession, _CALL, _HELD, _check, _text

__all__ = ["DraftRoutine"]


class _Stop(Exception):
    pass


class DraftRoutine:
    """One exclusive owner, one workflow and one fixed set of checkbox tables.

    Every value in steps maps a caption to (instruction, desired_boolean).
    Use plan(goal, captions) for a permutation, or next_step(goal, done, remaining)
    for one caption at a time. permit_step(prefix_including_current, index, record_id)
    and verify_complete(order, record_id) must independently return True.
    All callbacks except authority are async. Plan and policy are read-only.
    """

    def __init__(self, *, goal, steps, plan=None, next_step=None, permit_step, verify_complete,
                 exact_url=None, record_route=None, **session):
        _check(_text(goal) and type(steps) is dict and 2 <= len(steps) <= 8)
        _check(all(_text(k) and type(v) is tuple and len(v) == 2
                   and _text(v[0]) and type(v[1]) is bool for k, v in steps.items()))
        _check(len({v[0] for v in steps.values()}) == len(steps))
        _check((plan is None) != (next_step is None))
        _check(callable(plan if next_step is None else next_step) and callable(permit_step) and callable(verify_complete))
        self._next = next_step
        _check((exact_url is None) != (record_route is None))
        _check(exact_url is None or _text(exact_url))
        _check(session.get("radio_group") is None and session.get("storage") is None)
        self._session = DraftSession(record_route=record_route, **session)
        self._goal, self._steps = goal, MappingProxyType(dict(steps))
        self._titles = tuple(sorted(steps))
        self._plan, self._permit, self._verify = plan, permit_step, verify_complete
        self._url, self._columns = exact_url, None
        self._reset()

    def _reset(self):
        self._order, self._samples, self._uses = None, [], 0

    async def __aenter__(self):
        await self._session.__aenter__()
        return self

    async def __aexit__(self, *_):
        self._reset()
        await self._session.close()

    def _learn(self, order, signatures, repeated):
        if repeated:
            self._uses += 1
            return
        self._uses = 0
        if self._order != order:
            self._reset()
            self._order = order
        # Re-labelling records or varying only one table cannot promote a plan.
        if len(self._samples) < 3 and all(
            all(a != b for a, b in zip(signatures, prev, strict=True)) for prev in self._samples
        ):
            self._samples.append(signatures)

    async def run(self, page, *, record_id=None, reuse=False, within_ms=120000):
        """Process one document. A partial completion must never be replayed blindly."""
        s = self._session
        _check(s._p is not None and not s._closed and not s._busy and page not in _HELD)
        _check(type(reuse) is bool and type(within_ms) is int and 1 <= within_ms <= 1800000)
        _check(record_id is None if s._route is None else _text(record_id))
        if s._route is not None:
            _check(re.fullmatch(r"(?:[0-9]{1,32}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})", record_id))
        href = self._url if s._route is None else s._route.replace("{id}", record_id)
        start = time.monotonic()
        deadline = start + within_ms / 1000
        handle = None
        history, done = [], []
        current, source, reason = None, None, None
        status, uncertain = "handoff", False
        s._busy = True
        _HELD.add(page)

        def remaining():
            if s._closed or s._authority() != s._owner:
                raise _Stop("authority-changed")
            budget = int((deadline - time.monotonic()) * 1000)
            if budget <= 0:
                raise asyncio.TimeoutError
            return budget

        async def consult(fn, *args):
            timeout = remaining() / 1000
            job = asyncio.ensure_future(fn(*args))
            try:
                finished, _ = await asyncio.wait({job}, timeout=timeout)
                if not finished:
                    raise asyncio.TimeoutError
                remaining()
                return job.result()
            finally:
                if not job.done():
                    job.cancel()
                job.add_done_callback(lambda f: None if f.cancelled() else f.exception())

        async def check(op="bundleCheck", **options):
            remaining()
            reply = await handle.evaluate(_CALL, {"op": op, **options})
            remaining()
            if not reply["ok"]:
                raise _Stop(reply["reason"])
            if op == "bundleCheck" and reply["done"] != done:
                raise _Stop("unexpected-prefix")
            return reply

        try:
            remaining()
            handle = await page.evaluate_handle(s._source, {"discover": True, "visual": s._visual})
            frame = await check("bundle", expectedHref=href, titles=list(self._titles))
            if self._columns is not None and self._columns != frame["columns"]:
                raise _Stop("workflow-columns-changed")
            signatures = tuple(hashlib.sha256(json.dumps(
                rows, sort_keys=True, separators=(",", ":")).encode()).digest() for rows in frame["values"])
            repeated = reuse and len(self._samples) == 3 and self._uses < 5
            if repeated:
                order, source = self._order, "local"
            elif self._next is not None:
                order, source = (), "step-planner"
            else:
                source = "planner"
                answer = await consult(self._plan, self._goal, self._titles)
                if not (type(answer) in (list, tuple) and len(answer) == len(self._titles)
                        and all(_text(x) for x in answer) and tuple(sorted(answer)) == self._titles):
                    raise _Stop("invalid-order")
                order = tuple(answer)
                if len(self._samples) == 3 and order != self._order:
                    raise _Stop("order-disagreement")
            for index in range(len(self._titles)):
                current = None
                await check()
                if source == "step-planner":
                    available = tuple(k for k in self._titles if k not in done)
                    answer = await consult(self._next, self._goal, tuple(done), available)
                    if not _text(answer) or answer not in available:
                        raise _Stop("invalid-order")
                    current = answer
                    if len(self._samples) == 3 and answer != self._order[index]:
                        raise _Stop("order-disagreement")
                    order += (answer,)
                    await check()
                current = title = order[index]
                if await consult(self._permit, order[:index+1], index, record_id) is not True:
                    raise _Stop("step-denied")
                instruction, on = self._steps[title]
                # The same JSHandle performs the final cross-table check inside
                # begin and again in the renderer turn that activates a control.
                budget = remaining()
                uncertain = True
                r = await s._run_one(page, instruction=instruction, caption=title, on=on,
                                     reuse_choice=reuse, dispatch_within_ms=budget,
                                     record_id=record_id, bundle=handle)
                uncertain = r["status"] == "inspect"
                history.append(dict(caption=title, status=r["status"], dispatched=r["dispatched"],
                                    source=r.get("choice", {}).get("source"),
                                    reason=r.get("reason"), stage=r.get("choice", {}).get("stage")))
                if r["status"] not in ("changed", "already"):
                    raise _Stop(r.get("reason") or "step-declined")
                done.append(title)
            current = None
            await check()
            if await consult(self._verify, order, record_id) is not True:
                raise _Stop("completion-denied")
            await check()
            self._columns = frame["columns"]
            # No-op checks cannot promote an untested sequence of clicks.
            if repeated or all(step["status"] == "changed" for step in history):
                self._learn(order, signatures, repeated)
            else:
                self._reset()
            status = "done"
        except _Stop as exc:
            reason = str(exc)
        except asyncio.TimeoutError:
            reason = "deadline"
        except asyncio.CancelledError:
            self._reset()
            await s._retire()
            raise
        except Exception:
            reason = "workflow-unavailable"
        finally:
            try:
                if handle is not None:
                    with contextlib.suppress(Exception):
                        await asyncio.wait_for(handle.evaluate(_CALL, {"op": "bundleClose"}), 2)
                    with contextlib.suppress(Exception):
                        await handle.dispose()
            finally:
                s._busy = False
                _HELD.discard(page)
        if status != "done":
            self._reset()
            if done or uncertain:
                status = "inspect"
            if (status == "inspect" or reason in ("authority-changed", "order-disagreement")) and not s._closed:
                await s._retire()
        return dict(status=status, reason=reason, stopped_at=current, completed=done, steps=history,
                    order_source=source, order_examples=len(self._samples),
                    retired=s._closed, elapsed_ms=(time.monotonic()-start)*1000)
