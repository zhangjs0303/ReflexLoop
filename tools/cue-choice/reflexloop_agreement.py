"""Check whether a verified rule selects the same row under every typed bijection.

The host vouches for the set of possible meanings. No column translation is
inferred or remembered. Only the one active record is considered here.
"""
from dataclasses import dataclass
from datetime import date
from math import factorial, prod
import re

from reflexloop_columns import AlignmentError, _key, _table


def _require(ok):
    if not ok:
        raise AlignmentError("agreement-schema")


def _parse(value):
    # Match the narrow scalar grammar of playwright/draft-table.cjs.
    if value in ("true", "false"):
        return "flag", value == "true"
    if re.fullmatch(r"0|-?[1-9][0-9]{0,15}", value):
        _require(abs(int(value)) < 2**53)
        return "number", int(value)
    if re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        try:
            return "date", date.fromisoformat(value)
        except ValueError:
            pass
    raise AlignmentError("agreement-schema")


@dataclass(frozen=True)
class Agreement:
    groups: tuple
    alternatives: int
    checks: int
    # The witness is only for replay through the existing memory engine.
    # It is never presented as a discovered field correspondence.
    witness: tuple
    selected: str


def unanimous(source_names, fields, rule, view, names):
    """Return ephemeral evidence or abstain, without touching a browser."""
    rows = _table(view, names, minimum=2)
    _require(len(source_names) == len(names) and len(set(map(_key, source_names))) == len(names))
    before = {f["column"]: f["kind"] for f in fields}
    _require(set(before) == set(source_names[2:]))
    after, values = {}, {}
    for name in names[2:]:
        parsed = [_parse(row[name]) for row in rows.values()]
        kind = parsed[0][0]
        _require(all(k == kind for k, _ in parsed))
        after[name] = kind
        values[name] = [v for _, v in parsed]

    groups = []
    representative = {}
    for kind in ("label", "checkbox", "number", "date", "flag"):
        if kind in ("label", "checkbox"):
            i = int(kind == "checkbox")
            old, new = (source_names[i],), (names[i],)
        else:
            old = tuple(k for k in source_names[2:] if before[k] == kind)
            new = tuple(k for k in names[2:] if after[k] == kind)
        _require(len(old) == len(new))
        if not old:
            continue
        groups.append((kind, old, new))
        # Keep shared spellings fixed ONLY for the internal witness. The
        # unanimity check below still includes permutations of shared names.
        same = {_key(k): k for k in old}
        remaining = list(old)
        for k in new:
            if _key(k) in same:
                representative[k] = same[_key(k)]
                remaining.remove(representative[k])
        for k in new:
            if k not in representative:
                representative[k] = remaining.pop()
    _require(set(representative) == set(names))
    by_key = {_key(k): k for k in source_names}
    _require(all(by_key.get(_key(k), v) == v for k, v in representative.items()))

    op, where = rule["op"], rule.get("where")
    _require(op in ("min", "max", "only"))
    if op == "only":
        _require(where is not None and "key" not in rule)
        ranks = [None]
    else:
        kind = before.get(rule.get("key"))
        _require(kind in ("number", "date"))
        ranks = [k for k in after if after[k] == kind]
    filters = [None]
    if where is not None:
        _require(before.get(where["key"]) == "flag" and type(where["value"]) is bool)
        filters = [k for k in after if after[k] == "flag"]

    # One rank column and at most one flag of a DIFFERENT type are read.
    # Every such pair can be extended to a full bijection by matching the
    # remaining fields within each type. Irrelevant permutations do no work.
    winners = set()
    for flag in filters:
        pool = [i for i in range(len(rows)) if flag is None or values[flag][i] == where["value"]]
        if not pool:
            raise AlignmentError("agreement-undefined")
        for rank in ranks:
            best = pool
            if rank is not None:
                optimum = (min if op == "min" else max)(values[rank][i] for i in pool)
                best = [i for i in pool if values[rank][i] == optimum]
            if len(best) != 1:
                raise AlignmentError("agreement-undefined")
            winners.add(best[0])
    if len(winners) != 1:
        raise AlignmentError("agreement-disputed")
    return Agreement(tuple(groups), prod(factorial(len(old)) for _, old, _ in groups),
                     len(ranks)*len(filters), tuple((k, representative[k]) for k in names),
                     list(rows)[winners.pop()])
