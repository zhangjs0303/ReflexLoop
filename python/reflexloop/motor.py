"""Local point prediction from the clicks of an independent operator.

This module has no input device, desktop capture, network or LLM dependency.
A replay of an old action is NOT a pre-action shadow prediction.
"""
from __future__ import annotations

import copy
import hashlib
import json
from itertools import combinations
import math
import os
from pathlib import Path
import stat
import tempfile
import threading
import time

from . import motor_vision as vision

LIMIT = 32
MAX_FILE = 12 * 1024 * 1024
SCHEMA = 1
PREDICTION_TTL = 30.0


def _id(s):
    if not isinstance(s, str) or not (1 <= len(s) <= 160) or s != s.strip() or not s.isprintable():
        raise ValueError("invalid-identifier")
    return s


def _digest(payload):
    return hashlib.sha256(payload).hexdigest()


def _pack(v):
    return json.dumps(v, separators=(",", ":"), sort_keys=True, allow_nan=False).encode()


def _unique(entries):
    d = {}
    for k, v in entries:
        if k in d:
            raise ValueError("duplicate-key")
        d[k] = v
    return d


def _item(desc):
    return dict(desc=desc, seen=0, confirmed=[], shadows=[], samples=[], conflicts=0)


def _empty(scope):
    return dict(schema=SCHEMA, scope=scope, observations=0, recorded=0, preHits=0,
                misses=0, rejections=0, evictions=0, patterns=[])


def _ok(row):
    # Quantize predicted object centres. A clock, background noise or the
    # operator clicking off-centre must not constitute relocation evidence.
    return (len(row["confirmed"]) >= 3 and len(row["shadows"]) >= 2
            and any(max(abs(x-u),abs(y-v)) >= 4
                    for (x,y),(u,v) in combinations(row["samples"],2)))


def _reset(row):
    row.update(confirmed=[], shadows=[], samples=[], conflicts=row["conflicts"]+1)


def _add(items, key):
    if key not in items:
        items.append(key)
        del items[:-16]


def _check(d, scope):
    reference = _empty(scope)
    if (type(d) is not dict or d.keys() != reference.keys() or d["scope"] != scope
            or d["schema"] != SCHEMA or type(d["patterns"]) is not list or len(d["patterns"]) > LIMIT
            or any(type(d[k]) is not int or d[k] < 0 for k, v in reference.items() if type(v) is int)):
        raise ValueError("invalid-store")
    for r in d["patterns"]:
        if (type(r) is not dict or r.keys() != _item({}).keys() or type(r["desc"]) is not dict
                or any(type(r[k]) is not int or r[k] < 0 for k in ("seen","conflicts"))):
            raise ValueError("invalid-pattern")
        vision._unpack(r["desc"])
        samples = r["samples"]
        if (type(samples) is not list or len(samples) > 16 or
                any(type(a) is not list or len(a) != 2 or
                    any(type(k) is not int or not 0 <= k < 1024 for k in a) for a in samples)):
            raise ValueError("invalid-positions")
        for name in ("confirmed","shadows"):
            entries = r[name]
            if (type(entries) is not list or len(entries) > 16
                    or any(type(x) is not str or len(x) != 64 or not all(c in "0123456789abcdef" for c in x) for x in entries)
                    or len(set(entries)) != len(entries)):
                raise ValueError("invalid-evidence")


class MotorMemory:
    """One writer per (store directory, app, goal). Close or use a with-block.

    predict(png) may produce an advisory point. observe(...) never executes it.
    Coordinates use screenshot pixels. Supply a new episode for each independent
    run. Unknown visual changes are useful examples, never independent labels.
    """

    def __init__(self, *, app: str, goal: str, store=None):
        self._scope = _digest(_pack([_id(app), _id(goal)]))
        self._pending = None
        self._mutex = threading.RLock()
        self._closed = False
        self._lease = None
        self._path = None
        self._data = _empty(self._scope)
        if store is not None:
            try:
                self._open(Path(store).expanduser())
            except BaseException:
                self.close()
                raise

    def _open(self, folder):
        # A disk store requires POSIX locking. No lock is needed for in-memory use.
        import fcntl
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        attrs = folder.lstat()
        if not stat.S_ISDIR(attrs.st_mode) or attrs.st_uid != os.getuid() or attrs.st_mode & 0o077:
            raise ValueError("store-must-be-private-directory-0700")
        path = folder / (self._scope + ".json")
        self._lease = os.open(path.with_suffix(".lock"), os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        try:
            fcntl.flock(self._lease, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError("memory-in-use") from None
        self._path = path
        try:
            s = path.lstat()
        except FileNotFoundError:
            return
        if (not stat.S_ISREG(s.st_mode) or s.st_size > MAX_FILE or s.st_mode & 0o077
                or s.st_uid != os.getuid() or s.st_nlink != 1):
            raise ValueError("invalid-store-file")
        data = json.loads(path.read_bytes(), object_pairs_hook=_unique)
        _check(data, self._scope)
        self._data = data

    def _commit(self, d):
        if self._path is not None:
            data = _pack(d)
            if len(data) > MAX_FILE:
                raise ValueError("store-full")
            fd, file = tempfile.mkstemp(dir=self._path.parent, prefix=".reflexloop-")
            try:
                with os.fdopen(fd,"wb") as f:
                    f.write(data)
                    f.flush()
                    os.fsync(f.fileno())
                os.replace(file, self._path)
            finally:
                Path(file).unlink(missing_ok=True)
        self._data = d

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
            if self._lease is not None:
                os.close(self._lease)
                self._lease = None
            self._closed = True
            self._pending = None

    def cancel_prediction(self):
        with self._mutex:
            self._pending = None

    def forget(self):
        """Erase the current scope only. Keep the lock until close()."""
        with self._mutex:
            self._guard()
            self._pending = None
            if self._path is not None:
                self._path.unlink(missing_ok=True)
            self._data = _empty(self._scope)

    def status(self):
        with self._mutex:
            self._guard()
            d = self._data
            rows = d["patterns"]
            return dict(patterns=len(rows), suggestions=sum(_ok(r) for r in rows),
                        observations=d["observations"], recorded=d["recorded"],
                        priorMatches=d["preHits"], disagreements=d["misses"],
                        rejections=d["rejections"], evictions=d["evictions"],
                        inputControl=False, persistent=self._path is not None)

    def _scan(self, image):
        hits = []
        failures = []
        for i, row in enumerate(self._data["patterns"]):
            p = vision.locate(row["desc"], image)
            if "x" in p:
                hits.append((i, p))
            else:
                failures.append(p["reason"])
        def abstain(reason):
            return {"kind": "abstain", "reason": reason}, hits
        if "ambiguous" in failures:
            return abstain("ambiguous")
        if not hits:
            for reason in ("context-changed", "geometry-changed"):
                if reason in failures:
                    return abstain(reason)
            return abstain("no-match" if failures else "cold")
        # No voting over unrelated controls. All matched templates must agree.
        i, best = max(hits, key=lambda z: z[1]["score"])
        if any(math.dist((p["x"],p["y"]), (q["x"],q["y"])) > min(p["radius"],q["radius"])
               for (_,p),(_,q) in combinations(hits,2)):
            return abstain("competing-actions")
        trusted = all(_ok(self._data["patterns"][k]) for k,_ in hits)
        return dict(kind="suggestion" if trusted else "shadow", x=int(best["x"]), y=int(best["y"]),
                    radius=int(best["radius"]), score=round(float(best["score"]),5),
                    reason="verified-history" if trusted else "visual-history"), hits

    def predict(self, png: bytes):
        """Commit a prediction before the agent acts. No point means abstain."""
        with self._mutex:
            self._guard()
            self._pending = None
            image = vision.frame(png)
            decision, hits = self._scan(image)
            self._pending = (_digest(png), decision, hits, time.monotonic())
            return dict(decision)

    def observe(self, *, before: bytes, x: int, y: int, after: bytes,
                episode: str, outcome: str = "unknown"):
        with self._mutex:
            self._guard()
            pending, self._pending = self._pending, None
            if outcome not in ("unknown", "verified", "rejected"):
                raise ValueError("invalid-outcome")
            ep = _digest(_id(episode).encode())
            a, b = vision.frame(before), vision.frame(after)
            if a.shape != b.shape:
                raise ValueError("frame-size-changed")
            if type(x) is not int or type(y) is not int or not (0 <= x < a.shape[1] and 0 <= y < a.shape[0]):
                raise ValueError("point-outside-frame")
            key = _digest(before)
            prior = (pending is not None and pending[0] == key
                     and 0 <= time.monotonic() - pending[3] <= PREDICTION_TTL)
            pred, hits = pending[1:3] if prior else self._scan(a)
            def near(pos):
                return math.hypot(x-pos["x"], y-pos["y"]) <= pos["radius"]
            matching = [i for i,p in hits if near(p)]
            proposed = pred["kind"] != "abstain"
            agreement = proposed and all(near(p) for _,p in hits)
            feedback = vision.effect(a,b,x,y)
            changed = bool(feedback["changed"])
            d = copy.deepcopy(self._data)
            rows = d["patterns"]
            d["observations"] += 1
            if prior and proposed:
                d["preHits" if agreement else "misses"] += 1
            remote_only = changed and outcome == "unknown" and not feedback["near"]
            negative = outcome == "rejected" or not changed or remote_only
            if outcome == "rejected":
                d["rejections"] += 1
            if proposed and not agreement:
                # A different teacher action withdraws any previous recommendation.
                for k,_ in hits:
                    _reset(rows[k])
            if negative:
                if outcome == "rejected":
                    if pred["reason"] == "ambiguous":
                        # We cannot attribute this negative to a single copy.
                        # Quarantine the ambiguous templates for this view.
                        for row in rows:
                            if vision.locate(row["desc"],a)["reason"] == "ambiguous":
                                _reset(row)
                    for k in reversed(matching):
                        rows.pop(k)
                else:
                    for k in matching:
                        _reset(rows[k])
                reason = "rejected" if outcome == "rejected" else "remote-only" if remote_only else "no-effect"
                learned = False
            else:
                positions = dict(hits)
                if not matching:
                    desc = vision.describe(a,x,y)
                    if desc is not None:
                        # Store only templates that uniquely locate their own source.
                        same = vision.locate(desc,a)
                        if "x" in same and near(same):
                            if len(rows) >= LIMIT:
                                rows.pop(min(range(len(rows)),key=lambda k:(_ok(rows[k]),rows[k]["seen"])))
                                d["evictions"] += 1
                            matching = [len(rows)]
                            positions[len(rows)] = same
                            rows.append(_item(desc))
                learned = bool(matching)
                reason = "ambiguous-or-weak"
                if learned:
                    d["recorded"] += 1
                    reason = "visual-only" if outcome == "unknown" else "verified"
                    for k in matching:
                        row = rows[k]
                        row["seen"] += 1
                        if outcome == "verified" and ep not in row["confirmed"]:
                            if prior and agreement:
                                _add(row["shadows"], ep)
                            _add(row["confirmed"], ep)
                            p = positions[k]
                            _add(row["samples"],[p["x"]//8,p["y"]//8])
            self._commit(d)
            return dict(prediction=dict(pred), prior=prior, matched=agreement if prior and proposed else None,
                        learned=learned, reason=reason, localChange=bool(feedback["local"]),
                        changed=changed, inputControl=False, patterns=len(rows))
