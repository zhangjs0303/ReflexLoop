"""Version 1 on-disk format for MotorMemory. The caller owns a single writer."""

from __future__ import annotations

import hashlib
import json
import os
import re
import stat
import tempfile
from pathlib import Path

MAX_PATTERNS = 32
MAX_EVIDENCE = 16
MAX_BYTES = 12 * 1024 * 1024
SCHEMA = 1
_HASH = re.compile(r"[0-9a-f]{64}")


def unique_object(pairs):
    values = dict(pairs)
    if len(values) != len(pairs):
        raise ValueError("duplicate-key")
    return values


def _pack(data):
    return json.dumps(data, separators=(",", ":"), sort_keys=True, allow_nan=False).encode()


def _identifier(value):
    if not isinstance(value, str) or not 1 <= len(value) <= 160:
        raise ValueError("invalid-identifier")
    if not value.isprintable() or value.strip() != value:
        raise ValueError("invalid-identifier")
    return value


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def episode_id(name):
    return digest(_identifier(name).encode())


def scope_id(app, goal):
    return digest(_pack([_identifier(app), _identifier(goal)]))


def empty(scope):
    return {
        "schema": SCHEMA,
        "scope": scope,
        "observations": 0,
        "recorded": 0,
        "preHits": 0,
        "misses": 0,
        "rejections": 0,
        "evictions": 0,
        "patterns": [],
    }


def new_pattern(descriptor):
    return {
        "desc": descriptor,
        "seen": 0,
        "confirmed": [],
        "shadows": [],
        "samples": [],
        "conflicts": 0,
    }


def natural(value):
    # JSON booleans must never be interpreted as coordinates, counters or versions.
    return type(value) is int and value >= 0


def _records(value):
    return isinstance(value, list) and len(value) <= MAX_EVIDENCE


def _valid_cell(point):
    if not isinstance(point, list) or len(point) != 2:
        return False
    return all(natural(v) and v < 1024 for v in point)


def _check_pattern(row, validate_descriptor):
    if not isinstance(row, dict) or row.keys() != new_pattern(None).keys():
        raise ValueError("invalid-pattern")
    if not natural(row["seen"]) or not natural(row["conflicts"]):
        raise ValueError("invalid-pattern")
    validate_descriptor(row["desc"])
    samples = row["samples"]
    if not _records(samples) or not all(map(_valid_cell, samples)):
        raise ValueError("invalid-positions")
    for field in ("confirmed", "shadows"):
        entries = row[field]
        if not _records(entries) or not all(
            isinstance(s, str) and _HASH.fullmatch(s) for s in entries
        ):
            raise ValueError("invalid-evidence")
        if len(set(entries)) != len(entries):
            raise ValueError("invalid-evidence")


def _validate(data, scope, validate_descriptor):
    expected = empty(scope)
    if not isinstance(data, dict) or data.keys() != expected.keys():
        raise ValueError("invalid-store")
    if data["scope"] != scope or data["schema"] != SCHEMA:
        raise ValueError("invalid-store")
    if not all(natural(data[key]) for key in expected if key not in ("scope", "patterns")):
        raise ValueError("invalid-store")
    rows = data["patterns"]
    if not isinstance(rows, list) or len(rows) > MAX_PATTERNS:
        raise ValueError("invalid-store")
    for row in rows:
        _check_pattern(row, validate_descriptor)


def _private(attrs):
    return attrs.st_uid == os.getuid() and not attrs.st_mode & 0o077


class Store:
    """Lock only this app/goal pair. Never truncate or repair a malformed memory."""

    def __init__(self, folder: Path, scope: str):
        import fcntl  # POSIX locks are not needed for in-memory operation.

        self.path = folder / (scope + ".json")
        self.scope = scope
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        info = folder.lstat()
        if not stat.S_ISDIR(info.st_mode) or not _private(info):
            raise ValueError("store-must-be-private-directory-0700")
        flags = os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW
        self.lease = os.open(self.path.with_suffix(".lock"), flags, 0o600)
        try:
            fcntl.flock(self.lease, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            self.close()
            raise RuntimeError("memory-in-use") from None
        except OSError:
            self.close()
            raise

    def load(self, validate_descriptor):
        try:
            fd = os.open(self.path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        except FileNotFoundError:
            return empty(self.scope)
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or not _private(info):
                raise ValueError("invalid-store-file")
            raw = stream.read(MAX_BYTES + 1)
        if len(raw) > MAX_BYTES:
            raise ValueError("invalid-store-file")
        data = json.loads(raw, object_pairs_hook=unique_object)
        _validate(data, self.scope, validate_descriptor)
        return data

    def save(self, data):
        raw = _pack(data)
        if len(raw) > MAX_BYTES:
            raise ValueError("store-full")
        fd, name = tempfile.mkstemp(dir=self.path.parent, prefix=".reflexloop-")
        try:
            with os.fdopen(fd, "wb") as stream:
                stream.write(raw)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(name, self.path)
        finally:
            Path(name).unlink(missing_ok=True)

    def forget(self):
        self.path.unlink(missing_ok=True)

    def close(self):
        if self.lease is not None:
            os.close(self.lease)
            self.lease = None
