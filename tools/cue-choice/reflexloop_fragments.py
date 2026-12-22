"""Portable transition memory for a single verified, reversible checklist.

The owner explicitly allows grouping histories by the completed set. Advice
does not authorize input. Commit only after independently checking the result.
"""
from dataclasses import dataclass
import re


def _require(ok):
    if not ok:
        raise ValueError("invalid checklist evidence")


@dataclass(frozen=True)
class _Edge:
    target: str | None
    samples: tuple = ()
    uses: int = 0


class FragmentMemory:
    """Learn one successor per completed set, up to eight distinct sections.

    Evidence is a SHA-256 fingerprint of the next section's variable data.
    A confirmed fork is sticky for this owner. Local decisions spend audit
    credit but never count as examples. No I/O, page access or host callbacks.
    """
    def __init__(self, sections):
        names = tuple(sections)
        _require(2 <= len(names) <= 8 and all(type(k) is str and 0 < len(k) <= 256 for k in names))
        self._names = frozenset(names)
        _require(len(self._names) == len(names))
        self._edges = {}

    def _key(self, done):
        order = tuple(done)
        key = frozenset(order)
        _require(len(key) == len(order) and key < self._names)
        return key

    def lookup(self, done):
        """Return (candidate or None, reason, teacher example count, local uses)."""
        edge = self._edges.get(self._key(done))
        if edge is None:
            return None, "new", 0, 0
        if edge.target is None:
            return None, "branch", 0, 0
        n = len(edge.samples)
        if n < 3:
            return None, "learning", n, 0
        if edge.uses >= 5:
            return None, "audit", n, edge.uses
        return edge.target, "ready", n, edge.uses

    def supports(self, order):
        return bool(order and len(order) == len(self._names)
                    and all(self.lookup(order[:i])[0] == step for i, step in enumerate(order)))

    def commit(self, order, local, fingerprints):
        """Atomically observe a successful ticket. local[i] marks a reused link."""
        order, local = tuple(order), tuple(local)
        _require(len(order) == len(self._names) == len(local) and set(order) == self._names)
        _require(all(type(flag) is bool for flag in local) and set(fingerprints) == self._names)
        new = self._edges.copy()
        for i, target in enumerate(order):
            prefix = order[:i]
            key = self._key(prefix)
            sample = fingerprints[target]
            _require(type(sample) is bytes and len(sample) == 32)
            edge = self._edges.get(key, _Edge(target))
            if local[i]:
                _require(self.lookup(prefix)[0] == target)
                new[key] = _Edge(target, edge.samples, edge.uses + 1)
            elif edge.target != target:
                new[key] = _Edge(None)
            elif sample not in edge.samples:
                # Duplicating a teacher example cannot renew the audit budget.
                new[key] = _Edge(target, (*edge.samples[-2:], sample))
        self._edges = new

    def export(self):
        return [[sorted(key), edge.target, [v.hex() for v in edge.samples], edge.uses]
                for key, edge in self._edges.items()]

    def restore(self, rows):
        _require(type(rows) is list and len(rows) < 2 ** len(self._names))
        new = {}
        for prefix, target, samples, uses in rows:
            _require(type(prefix) is list and type(samples) is list and type(uses) is int)
            key = self._key(prefix)
            _require(key not in new and 0 <= uses <= 5)
            if target is None:
                _require(not samples and not uses)
            else:
                _require(target in self._names - key and 1 <= len(samples) <= 3)
                _require(not uses or len(samples) == 3)
            _require(all(type(x) is str and re.fullmatch("[0-9a-f]{64}", x) for x in samples)
                     and len(set(samples)) == len(samples))
            new[key] = _Edge(target, tuple(bytes.fromhex(x) for x in samples), uses)
        self._edges = new
