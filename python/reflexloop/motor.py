"""Observe a click and predict a point. No capture, input or provider calls."""

from __future__ import annotations

import copy
import math
import threading
import time
from dataclasses import dataclass
from itertools import combinations
from pathlib import Path

from . import motor_store as storage
from . import motor_vision as vision

PREDICTION_TTL = 30.0
CELL_SIZE = 8
MIN_CELL_SHIFT = 4


def _eligible(row):
    """Require independent verification and evidence of object relocation."""
    if len(row["confirmed"]) < 3 or len(row["shadows"]) < 2:
        return False
    return any(
        max(abs(x - u), abs(y - v)) >= MIN_CELL_SHIFT
        for (x, y), (u, v) in combinations(row["samples"], 2)
    )


def _withdraw(row):
    row.update(confirmed=[], shadows=[], samples=[], conflicts=row["conflicts"] + 1)


def _remember(items, key):
    if key not in items:
        items.append(key)
        del items[: -storage.MAX_EVIDENCE]


def _record(row, location, episode, verified, predicted):
    row["seen"] += 1
    if not verified or episode in row["confirmed"]:
        return
    if predicted:
        _remember(row["shadows"], episode)
    _remember(row["confirmed"], episode)
    # Use the matched object's centre. Pointer jitter is not evidence of movement.
    _remember(row["samples"], [location["x"] // CELL_SIZE, location["y"] // CELL_SIZE])


def _near(hit, x, y):
    return math.hypot(x - hit["x"], y - hit["y"]) <= hit["radius"]


def _agree(a, b):
    # Both tolerances must cover the separation, even when a third hit is better.
    return _near(a, b["x"], b["y"]) and _near(b, a["x"], a["y"])


@dataclass(frozen=True)
class _Scan:
    decision: dict
    hits: dict
    ambiguous: tuple


@dataclass(frozen=True)
class _Forecast:
    key: str
    scan: _Scan
    finished: float

    def applies(self, png):
        age = time.monotonic() - self.finished
        return 0 <= age <= PREDICTION_TTL and self.key == storage.digest(png)


def _scan(rows, image):
    hits = {}
    ambiguous = []
    failures = set()
    for i, row in enumerate(rows):
        result = vision.locate(row["desc"], image)
        if "x" in result:
            hits[i] = result
        else:
            failures.add(result["reason"])
            if result["reason"] == "ambiguous":
                ambiguous.append(i)

    def abstain(reason):
        return _Scan({"kind": "abstain", "reason": reason}, hits, tuple(ambiguous))

    if ambiguous:
        return abstain("ambiguous")
    if not hits:
        for reason in ("context-changed", "geometry-changed"):
            if reason in failures:
                return abstain(reason)
        return abstain("no-match" if failures else "cold")
    if not all(_agree(a, b) for a, b in combinations(hits.values(), 2)):
        return abstain("competing-actions")

    best = max(hits.values(), key=lambda hit: hit["score"])
    trusted = all(_eligible(rows[i]) for i in hits)
    decision = {
        "kind": "suggestion" if trusted else "shadow",
        "x": int(best["x"]),
        "y": int(best["y"]),
        "radius": int(best["radius"]),
        "score": round(float(best["score"]), 5),
        "reason": "verified-history" if trusted else "visual-history",
    }
    return _Scan(decision, hits, ())


def _skip_reason(outcome, feedback):
    if outcome == "rejected":
        return "rejected"
    if not feedback["changed"]:
        return "no-effect"
    # Opening a panel can change almost every pixel. Only a passive change
    # confined to a distant region is insufficient evidence for an example.
    if outcome == "unknown" and not feedback["near"]:
        return "remote-only"
    return None


def _learn(data, scan, image, x, y, episode, outcome, feedback, prior):
    """Update a private copy. A prospective comparison never uses the outcome."""
    rows = data["patterns"]
    data["observations"] += 1
    matching = {i: p for i, p in scan.hits.items() if _near(p, x, y)}
    proposed = scan.decision["kind"] != "abstain"
    agrees = proposed and len(matching) == len(scan.hits)
    matched = agrees if prior and proposed else None
    if matched is not None:
        data["preHits" if matched else "misses"] += 1

    withdraw = set(scan.hits) if proposed and not agrees else set()
    skip = _skip_reason(outcome, feedback)
    if skip == "rejected":
        data["rejections"] += 1
        withdraw.update(scan.ambiguous)
    elif skip:
        withdraw.update(matching)
    for index in withdraw:
        _withdraw(rows[index])
    if skip:
        if skip == "rejected":
            for index in sorted(matching, reverse=True):
                rows.pop(index)
        return matched, False, skip

    if not matching:
        descriptor, position, reason = vision.learn_anchor(image, x, y)
        if descriptor is None:
            return matched, False, reason
        if len(rows) >= storage.MAX_PATTERNS:
            oldest = min(rows, key=lambda r: (_eligible(r), r["seen"]))
            rows.remove(oldest)
            data["evictions"] += 1
        matching[len(rows)] = position
        rows.append(storage.new_pattern(descriptor))

    verified = outcome == "verified"
    for index, position in matching.items():
        _record(rows[index], position, episode, verified, matched is True)
    data["recorded"] += 1
    return matched, True, "verified" if verified else "visual-only"


class MotorMemory:
    """One writer per (store directory, app, goal). Use as a context manager.

    Call predict with a fresh window PNG before the host acts. After a real
    click call observe with the same PNG, the screenshot pixel coordinates,
    and a settled after frame. Only the host can supply an independent verdict.
    """

    def __init__(self, *, app: str, goal: str, store=None):
        self._scope = storage.scope_id(app, goal)
        self._pending = None
        self._mutex = threading.RLock()
        self._closed = False
        self._store = None
        self._data = storage.empty(self._scope)
        if store is not None:
            self._store = storage.Store(Path(store).expanduser(), self._scope)
            try:
                self._data = self._store.load(vision._unpack)
            except BaseException:
                self.close()
                raise

    def _guard(self):
        if self._closed:
            raise RuntimeError("observer-closed")

    def __enter__(self):
        self._guard()
        return self

    def __exit__(self, *unused):
        self.close()

    def close(self):
        with self._mutex:
            if self._store is not None:
                self._store.close()
            self._closed = True
            self._pending = None

    def cancel_prediction(self):
        with self._mutex:
            self._pending = None

    def forget(self):
        """Erase only the current scope, keeping the lock until close()."""
        with self._mutex:
            self._guard()
            self._pending = None
            if self._store is not None:
                self._store.forget()
            self._data = storage.empty(self._scope)

    def status(self):
        with self._mutex:
            self._guard()
            d = self._data
            rows = d["patterns"]
            return {
                "patterns": len(rows),
                "suggestions": sum(map(_eligible, rows)),
                "observations": d["observations"],
                "recorded": d["recorded"],
                "priorMatches": d["preHits"],
                "disagreements": d["misses"],
                "rejections": d["rejections"],
                "evictions": d["evictions"],
                "inputControl": False,
                "persistent": self._store is not None,
            }

    def predict(self, png: bytes):
        """Only the next matching observation can credit this prediction."""
        with self._mutex:
            self._guard()
            self._pending = None
            scan = _scan(self._data["patterns"], vision.frame(png))
            self._pending = _Forecast(storage.digest(png), scan, time.monotonic())
            return dict(scan.decision)

    def observe(
        self, *, before: bytes, x: int, y: int, after: bytes, episode: str, outcome: str = "unknown"
    ):
        with self._mutex:
            self._guard()
            pending, self._pending = self._pending, None
            if outcome not in ("unknown", "verified", "rejected"):
                raise ValueError("invalid-outcome")
            ep = storage.episode_id(episode)
            a, b = vision.frame(before), vision.frame(after)
            if a.shape != b.shape:
                raise ValueError("frame-size-changed")
            if (
                not storage.natural(x)
                or not storage.natural(y)
                or x >= a.shape[1]
                or y >= a.shape[0]
            ):
                raise ValueError("point-outside-frame")

            prior = pending is not None and pending.applies(before)
            scan = pending.scan if prior else _scan(self._data["patterns"], a)
            feedback = vision.effect(a, b, x, y)
            updated = copy.deepcopy(self._data)
            matched, learned, reason = _learn(updated, scan, a, x, y, ep, outcome, feedback, prior)
            if self._store is not None:
                self._store.save(updated)
            self._data = updated

            return {
                "prediction": dict(scan.decision),
                "prior": prior,
                "matched": matched,
                "learned": learned,
                "reason": reason,
                "localChange": bool(feedback["local"]),
                "nearChange": bool(feedback["near"]),
                "effect": feedback["reason"],
                "changed": bool(feedback["changed"]),
                "inputControl": False,
                "patterns": len(updated["patterns"]),
            }
