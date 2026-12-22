"""Check whether a verified rule selects the same row under every typed bijection.

This pure module evaluates one active record. An optional, independently
verified field answer can narrow the host-authorized set of meanings.
"""
from dataclasses import dataclass
from datetime import date
from math import factorial, prod
import re

if __package__:
    from .reflexloop_columns import AlignmentError, _key, _table
else:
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


@dataclass(frozen=True)
class Choices:
    groups: tuple
    witness: tuple
    keys: tuple
    votes: tuple  # (rank header, filter header, row label or None)

    def question(self):
        """Find one source field whose meaning settles every possible branch."""
        if len({v[2] for v in self.votes}) == 1:
            return None
        for axis, key in enumerate(self.keys):
            if key is None:
                continue
            branches = {}
            for vote in self.votes:
                branches.setdefault(vote[axis], set()).add(vote[2])
            # None is a distinct outcome: that answer must lead to abstention.
            if all(len(branch) == 1 for branch in branches.values()):
                return key, tuple(branches)
        return None

    def decide(self, binding=None):
        options = prod(factorial(len(old)) for _, old, _ in self.groups)
        witness = dict(self.witness)
        votes = self.votes
        if binding is not None:
            question = self.question()
            _require(question is not None)
            key, candidates = question
            _require(type(binding) is tuple and len(binding) == 2 and binding[0] == key
                     and type(binding[1]) is str and binding[1] in candidates)
            name = binding[1]
            axis = self.keys.index(key)
            votes = tuple(v for v in votes if v[axis] == name)
            options //= len(candidates)
            prior = next(k for k, v in witness.items() if v == key)
            witness[prior], witness[name] = witness[name], witness[prior]
            # The JS adapter forbids reassigning an exact shared header.
            shared = {_key(k): k for k in witness.values()}
            if any(shared.get(_key(k), v) != v for k, v in witness.items()):
                raise AlignmentError("field-name-conflict")
        winners = {v[2] for v in votes}
        if None in winners:
            raise AlignmentError("agreement-undefined")
        if len(winners) != 1:
            raise AlignmentError("agreement-disputed")
        return Agreement(self.groups, options, len(self.votes), tuple(witness.items()), winners.pop())


def unanimous(source_names, fields, rule, view, names):
    """Keep strict behavior for integrations without field advice."""
    return choices(source_names, fields, rule, view, names).decide()


def choices(source_names, fields, rule, view, names):
    """Compute all relevant votes, including ties and empty selections."""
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
    votes = []
    labels = tuple(rows)
    for flag in filters:
        pool = [i for i in range(len(rows)) if flag is None or values[flag][i] == where["value"]]
        for rank in ranks:
            best = pool
            if rank is not None and pool:
                optimum = (min if op == "min" else max)(values[rank][i] for i in pool)
                best = [i for i in pool if values[rank][i] == optimum]
            votes.append((rank, flag, labels[best[0]] if len(best) == 1 else None))
    return Choices(tuple(groups), tuple((k, representative[k]) for k in names),
                   (rule.get("key"), where["key"] if where else None), tuple(votes))
