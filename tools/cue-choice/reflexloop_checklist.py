"""Execute an in-memory handoff on an exclusive, reversible checklist.

The host exposes read() and press(revision, kind, name, deadline_ns). It must
check the monotone revision, deadline and authority atomically with activation.
The observer owns no UI handles. It never sends actions to the OS directly.
"""
import asyncio
import time
import unicodedata
from dataclasses import dataclass

if __package__:
    from .reflexloop_agreement import _parse
    from .reflexloop_columns import _key, AlignmentError
else:
    from reflexloop_agreement import _parse
    from reflexloop_columns import _key, AlignmentError


class _Stop(Exception):
    pass


def _need(ok, reason="invalid-view"):
    if not ok:
        raise _Stop(reason)


def _name(s):
    _need(type(s) is str and 0 < len(s) <= 256 and s.strip() == s
          and not any(unicodedata.category(ch) in ("Cc", "Cf", "Cs") for ch in s))
    return s


def _names(values):
    _need(type(values) is list)
    names = tuple(map(_name, values))
    _need(len(set(map(_key, names))) == len(names), "ambiguous-control")
    return names


@dataclass(frozen=True)
class View:
    revision: int
    record: str
    available: tuple
    done: tuple
    active: str | None
    columns: tuple
    rows: tuple

    @classmethod
    def read(cls, raw, record, names):
        _need(type(raw) is dict and set(raw) == {"revision", "record", "available", "done",
                                                 "active", "columns", "rows", "clear"})
        _need(raw["clear"] is True, "interrupted")
        rev = raw["revision"]
        _need(type(rev) is int and 0 <= rev < 2**53 and _name(raw["record"]) == record)
        available, active = _names(raw["available"]), raw["active"]
        _need(type(raw["done"]) is list and len(raw["done"]) <= len(names))
        _need(all(type(d) is list and len(d)==2 for d in raw["done"]))
        done = tuple((_name(t),_name(v)) for t,v in raw["done"])
        finished = {k for k,_ in done}
        _need(len(finished)==len(done) and finished <= names)
        _need(set(available) == names - finished and (active is None or _name(active) in available))
        columns, rows = _names(raw["columns"]), raw["rows"]
        _need(type(rows) is list)
        if active is None:
            _need(not rows and not columns)
        else:
            _need(1 <= len(columns) <= 8 and 2 <= len(rows) <= 16)
            _need(all(type(row) is list and len(row) == 1+len(columns) for row in rows))
            _names([r[0] for r in rows])
        return cls(rev, record, available, done, active, columns,
                   tuple(tuple(map(_name,row)) for row in rows))


def _predict(view, fields, rule):
    kinds = {f["column"]: f["kind"] for f in fields}
    _need(set(view.columns) == set(kinds), "schema-changed")
    eligible = []
    where = rule.get("where")
    op = rule["op"]
    _need(op in ("min", "max", "only"), "rule-unavailable")
    for label, *row in view.rows:
        cells = {}
        for k,v in zip(view.columns, row, strict=True):
            try:
                kind, value = _parse(v)
            except AlignmentError:
                raise _Stop("schema-changed") from None
            _need(kind == kinds[k], "schema-changed")
            cells[k] = value
        if where is None or cells[where["key"]] is where["value"]:
            eligible.append((label, None if op=="only" else cells[rule["key"]]))
    _need(eligible, "no-match")
    if op != "only":
        best = (min if op=="min" else max)(v for _,v in eligible)
        eligible = [(s,v) for s,v in eligible if v == best]
    _need(len(eligible)==1, "ambiguous-choice")
    return eligible[0][0]


class Checklist:
    """One live owner, no target-side training and no refill on a new surface."""
    def __init__(self, fragments, rules, budget, authority, owner, goal, steps):
        self._authority, self._owner = authority, owner
        self._fragments, self._rules = fragments, rules
        self._names, self._budget = frozenset(steps), budget
        _names(list(steps))
        self._goal, self._steps = goal, tuple(sorted(steps.items()))
        self._busy = self._retired = False
        self._spent = {}

    @property
    def remaining(self):
        return 0 if self._retired else self._budget

    @classmethod
    async def direct(cls, host, *, goal, steps, authority, record, authorize, choose_section,
                     choose_row, permit, verify, within_ms=30000):
        """Use the same guarded action loop without access to any learned rule."""
        owner = _name(authority())
        agent = cls(None, None, 1, authority, owner, goal, steps)
        return await agent._execute(host, record=record, authorize=authorize,
                                    choose_section=choose_section, choose_row=choose_row,
                                    permit=permit, verify=verify, within_ms=within_ms)

    async def run(self, host, *, record, authorize, choose_section, permit, verify, within_ms=30000):
        """Run one new draft. Any uncertain effect retires the handoff."""
        return await self._execute(host, record=record, authorize=authorize,
                                   choose_section=choose_section, choose_row=None,
                                   permit=permit, verify=verify, within_ms=within_ms)

    async def _execute(self, host, *, record, authorize, choose_section, choose_row, permit, verify, within_ms, practice=None):
        direct = self._fragments is None
        if ((direct or practice is not None) and not callable(choose_row)) or (
                not direct and practice is None and choose_row is not None):
            raise ValueError("invalid decision mode")
        if (self._busy or self._retired or type(within_ms) is not int or not 1 <= within_ms <= 1800000
                or not all(callable(f) for f in (authorize,choose_section,permit,verify))):
            raise ValueError("invalid or retired checklist")
        self._busy = True
        deadline = time.monotonic_ns() + within_ms * 1000000
        events, done = [], ()
        observations, forecasts = [], []
        status, reason, attempted = "handoff", None, False

        def guard():
            _need(self._authority() == self._owner, "authority-changed")
            remaining = (deadline-time.monotonic_ns())/1e9
            _need(remaining > 0, "deadline")
            return remaining

        async def call(fn, *args):
            timeout = guard()
            result = await asyncio.wait_for(fn(*args), timeout)
            guard()
            return result

        async def read():
            return View.read(await call(host.read), record, self._names)

        async def apply(view, kind, title, origin):
            nonlocal attempted
            _need(await call(permit, view, kind, title) is True, "denied")
            _need(await read() == view, "view-changed")
            attempted = True
            events.append(dict(kind=kind, target=title, source=origin, confirmed=False))
            _need(await call(host.press, view.revision, kind, title, deadline) is True, "not-activated")
            new = await read()
            _need(new.revision == view.revision+1, "revision-mismatch")
            if kind == "open":
                _need(new.active == title and new.done == view.done and new.available == view.available,
                      "wrong-section")
            else:
                _need(new.active is None and new.done == view.done+((view.active, title),)
                      and new.available == tuple(t for t in view.available if t != view.active), "wrong-receipt")
            events[-1]["confirmed"] = True
            return new

        try:
            _name(record)
            _need(self._budget > 0, "source-audit-due")
            _need(await call(authorize, record, self._goal, self._steps) is True, "authority-denied")
            if practice is not None:
                practice._begin(record)
            view = await read()
            _need(not view.done and view.active is None, "not-empty")
            self._budget -= 1
            while view.available:
                path = tuple(k for k,_ in done)
                key = frozenset(path)
                local = False
                if not direct:
                    candidate, _, _, used = self._fragments.lookup(path)
                    local = candidate is not None and used+self._spent.get(key,0) < 5
                name = candidate if local else await call(choose_section, view)
                _need(type(name) is str and name in view.available, "no-section")
                table = await apply(view, "open", name, "local" if local else "teacher")
                if local and practice is None:
                    self._spent[key] = self._spent.get(key,0)+1
                shadow = None
                if practice is not None:
                    choice, shadow = practice._propose(table)
                    if shadow is not None:
                        forecasts.append(dict(section=name,revision=table.revision,predicted=shadow))
                elif direct:
                    choice = None
                else:
                    choice = _predict(table, *self._rules[name])
                asked = choice is None
                if asked:
                    choice = await call(choose_row, table)
                    _need(type(choice) is str and choice in [r[0] for r in table.rows], "no-row")
                if shadow is not None:
                    forecasts[-1].update(teacher=choice,matched=shadow==choice)
                view = await apply(table, "pick", choice, "teacher" if asked else "local")
                if practice is not None:
                    observations.append((table, choice, local, not asked, shadow))
                done = view.done
            _need(await call(verify, view) is True, "review-denied")
            _need(await read() == view, "view-changed")
            if practice is not None:
                # The host may permanently seal the surface at this point.
                _need(await call(practice._review, view, tuple(item[0] for item in observations)) is True,
                      "practice-review-denied")
                practice._commit(record, observations, guard)
            status = "done"
        except _Stop as exc:
            reason = str(exc)
        except asyncio.TimeoutError:
            reason = "deadline"
        except asyncio.CancelledError:
            self._retired = True
            raise
        except Exception:
            reason = "host-unavailable"
        finally:
            if status != "done" and (attempted or reason == "authority-changed"):
                self._retired = True
                status = "inspect" if attempted else "handoff"
            self._busy = False
        return dict(status=status, reason=reason, done=done, events=events,
                    remaining=self.remaining, retired=self._retired,
                    **(dict(shadow=forecasts) if practice is not None else {}))
