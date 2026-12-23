"""Local visual correspondences for observation and shadow forecasts.

Inputs are pixels from an already-scoped surface. A match is a *prediction*,
not a clickable region, a permission, or evidence of task success. We never
fall back to replaying the previous screen coordinates.
"""

from __future__ import annotations

import base64
import binascii
import math
import struct

import cv2
import numpy as np

_MAX_SIDE = 8192
_MAX_PIXELS = 16_777_216
_MAX_BYTES = 32 * 1024 * 1024
_MAX_RADIUS = 72
_RADII = (10, 16, 24, 36, 52, _MAX_RADIUS)
_MAX_PEAKS = 64
_MAX_PATCH = 2 * _MAX_RADIUS + 1
_GRID = (16, 12)
_PNG = b"\x89PNG\r\n\x1a\n"


def _decode(png, patch=False):
    limit = _MAX_PATCH if patch else _MAX_SIDE
    max_bytes = 80_000 if patch else _MAX_BYTES
    if type(png) is not bytes or not 45 <= len(png) <= max_bytes:
        raise ValueError("bad-png")
    if not png.startswith(_PNG + b"\0\0\0\rIHDR"):
        raise ValueError("bad-png")
    w, h, bits = struct.unpack_from(">IIB", png, 16)
    if not (1 <= min(w, h) <= max(w, h) <= limit and w * h <= _MAX_PIXELS and bits == 8):
        raise ValueError("unsupported-frame")
    # Strip non-pixel chunks (notably text, profiles and orientation) before
    # decoding. Keep the caller's pixel coordinate system, including on Retina.
    pos = 8
    clean = bytearray(_PNG)
    for _ in range(8192):
        if pos + 12 > len(png):
            raise ValueError("bad-png")
        n, tag = struct.unpack_from(">I4s", png, pos)
        end = pos + n + 12
        if end > len(png) or (tag == b"IHDR" and pos != 8) or tag in (b"acTL", b"fcTL", b"fdAT"):
            raise ValueError("bad-png")
        if tag in (b"IHDR", b"PLTE", b"tRNS", b"IDAT", b"IEND"):
            if (
                binascii.crc32(memoryview(png)[pos + 4 : end - 4])
                != struct.unpack_from(">I", png, end - 4)[0]
            ):
                raise ValueError("bad-png")
            clean.extend(png[pos:end])
        pos = end
        if tag == b"IEND":
            if n or pos != len(png):
                raise ValueError("bad-png")
            break
    else:
        raise ValueError("bad-png")
    try:
        a = cv2.imdecode(np.frombuffer(clean, np.uint8), cv2.IMREAD_UNCHANGED)
    except cv2.error as exc:
        raise ValueError("bad-png") from exc
    if a is None or a.shape[:2] != (h, w) or a.dtype != np.uint8:
        raise ValueError("bad-png")
    if a.ndim == 2:
        return cv2.cvtColor(a, cv2.COLOR_GRAY2BGR)
    if a.shape[2] == 4:
        # Composite the window onto black, discarding hidden colours.
        alpha = cv2.cvtColor(a[:, :, 3], cv2.COLOR_GRAY2BGR)
        return cv2.multiply(a[:, :, :3], alpha, scale=1 / 255)
    return a


def frame(png: bytes) -> np.ndarray:
    """Decode a single bounded, 8-bit PNG to uint8 BGR at its native size."""
    return _decode(png)


def _valid(a):
    if not isinstance(a, np.ndarray) or a.dtype != np.uint8 or a.ndim != 3:
        return False
    h, w, channels = a.shape
    return channels == 3 and 1 <= min(h, w) <= max(h, w) <= _MAX_SIDE and h * w <= _MAX_PIXELS


def _point(a, x, y):
    if not _valid(a) or type(x) is not int or type(y) is not int:
        raise ValueError("invalid-point")
    if not (0 <= x < a.shape[1] and 0 <= y < a.shape[0]):
        raise ValueError("invalid-point")


def _context(a):
    # Coarse quantized tile statistics for rejecting scene changes. No full
    # screenshots, global pointer locations, or absolute match priors.
    w, h = _GRID
    thumb = cv2.resize(a, (w * 5, h * 5), interpolation=cv2.INTER_AREA)
    means = cv2.resize(thumb, (w, h), interpolation=cv2.INTER_AREA)
    detail = cv2.absdiff(thumb, cv2.resize(means, (w * 5, h * 5), interpolation=cv2.INTER_NEAREST))
    spread = cv2.resize(detail, (w, h), interpolation=cv2.INTER_AREA).max(axis=2)
    return np.dstack((means, spread)) // 8


def _context_ok(old, now):
    delta = cv2.absdiff(old, now).max(axis=2)
    # Moving an icon tends to swap two areas of colour. An added panel
    # usually changes their sum. Suppress single-bin quantization jitter.
    moved = delta >= 2
    rgb_shift = now[:, :, :3].astype(np.int16) - old[:, :, :3]
    bias = np.abs(np.where(moved[:, :, None], rgb_shift, 0).mean(axis=(0, 1))).max()
    if bias >= 0.55 or moved.mean() >= 0.26:
        return False
    return bool(
        (np.mean(delta >= 5) < 0.095 and delta.mean() < 1.72)
        or (bias < 0.12 and np.mean(delta >= 5) < 0.18 and delta.mean() < 3.3)
    )


def _tier(im, x, y, r):
    p = im[y - r : y + r + 1, x - r : x + r + 1]
    _, dev = cv2.meanStdDev(p)
    if dev.max() < 10:
        return False
    # Two independent gradients are necessary to constrain a 2D location.
    channel = cv2.extractChannel(p, int(dev.argmax()))
    gx, gy = cv2.spatialGradient(channel)
    if min(np.count_nonzero(np.abs(gx) > 60), np.count_nonzero(np.abs(gy) > 60)) < 6:
        return False
    yy, xx = np.nonzero((np.abs(gx) + np.abs(gy)) > 80)
    # Avoid learning an unrelated neighbour from a blank click. Require
    # structure close to the point or enclosing it from both axes.
    if len(xx) < max(12, r):
        return False
    central = np.any((xx - r) ** 2 + (yy - r) ** 2 <= (r * 0.40) ** 2)
    enclosed = xx.min() < r - 2 and xx.max() > r + 2 and yy.min() < r - 2 and yy.max() > r + 2
    return bool(central or enclosed)


def _crop(image, x, y, radius):
    return image[y - radius : y + radius + 1, x - radius : x + radius + 1]


def _core(image, x, y, limit):
    """Choose the smallest central feature that constrains both axes."""
    if limit < 9:
        return None
    for radius in sorted({min(limit, step) for step in _RADII}):
        if _tier(image, x, y, radius):
            return radius
    return None


def _radii(image, x, y, core, limit):
    # Preserve an edge margin when possible, then try larger neighbourhoods.
    margin = min(limit, core + max(6, core // 3))
    if not _tier(image, x, y, margin):
        margin = core
    yield margin
    for radius in sorted({min(limit, step) for step in _RADII}):
        if radius > margin and _tier(image, x, y, radius):
            yield radius


def _descriptor(image, patch):
    ok, raw = cv2.imencode(".png", patch, [cv2.IMWRITE_PNG_COMPRESSION, 1])
    if not ok or len(raw) > 80_000:
        return None
    radius = patch.shape[0] // 2
    return {
        "v": 1,
        "shape": list(image.shape[:2]),
        "anchor": [radius, radius],
        "patch": base64.b64encode(raw).decode("ascii"),
        "context": base64.b64encode(_context(image)).decode("ascii"),
    }


def _bounds(image, x, y):
    _point(image, x, y)
    h, w = image.shape[:2]
    return min(x, y, w - 1 - x, h - 1 - y, min(h, w) // 4, _MAX_RADIUS)


def describe(before, x: int, y: int) -> dict | None:
    """Extract a single local patch. Use learn_anchor for uniqueness checks."""
    limit = _bounds(before, x, y)
    core = _core(before, x, y, limit)
    if core is None:
        return None
    first = next(_radii(before, x, y, core, limit))
    return _descriptor(before, _crop(before, x, y, first))


def _int_pair(value):
    # bool is an int subclass, but is not a pixel coordinate.
    return type(value) is list and len(value) == 2 and all(type(n) is int for n in value)


def _unpack(d):
    fields = {"v", "shape", "anchor", "patch", "context"}
    if type(d) is not dict or set(d) != fields or type(d["v"]) is not int or d["v"] != 1:
        raise ValueError("invalid-descriptor")
    if not _int_pair(d["shape"]) or not _int_pair(d["anchor"]):
        raise ValueError("invalid-descriptor")
    if type(d["patch"]) is not str or len(d["patch"]) > 107_000:
        raise ValueError("invalid-descriptor")
    if type(d["context"]) is not str or len(d["context"]) != 1024:
        raise ValueError("invalid-descriptor")

    r, q = d["anchor"]
    if r != q or not 9 <= r <= min(_MAX_RADIUS, min(d["shape"]) // 4):
        raise ValueError("invalid-descriptor")
    if max(d["shape"]) > _MAX_SIDE or math.prod(d["shape"]) > _MAX_PIXELS:
        raise ValueError("invalid-descriptor")
    p = _decode(base64.b64decode(d["patch"], validate=True), patch=True)
    ctx = np.frombuffer(base64.b64decode(d["context"], validate=True), np.uint8)
    if p.shape[:2] != (2 * r + 1, 2 * r + 1) or not _tier(p, r, r, r) or ctx.max() > 31:
        raise ValueError("invalid-descriptor")
    return p, r, ctx.reshape((_GRID[1], _GRID[0], 4))


def _appearance(reference, candidate):
    """Check colour and local differences even when correlation is high."""
    smoothed = cv2.GaussianBlur(candidate, (3, 3), 0)
    diff = cv2.absdiff(smoothed, reference)
    mae = float(diff.mean())
    if mae > 15 or np.mean(diff.max(axis=2) > 48) > 0.10:
        return None
    # A contrasting neighbour must not disappear into a large patch average.
    cells = max(5, round(len(candidate) / 10))
    if cv2.resize(diff, (cells, cells), interpolation=cv2.INTER_AREA).max() > 62:
        return None
    return 1 - mae / 180


def _candidates(image, feature):
    """Search at native pixel scale, without using the demonstrated location.

    Downsampling the image and the patch independently can hide the true peak
    on detailed textures and, worse, hide only one of two identical matches.
    """
    channel = int(cv2.meanStdDev(feature)[1].argmax())
    scores = cv2.matchTemplate(
        cv2.extractChannel(image, channel),
        cv2.extractChannel(feature, channel),
        cv2.TM_CCOEFF_NORMED,
    )
    reference = cv2.GaussianBlur(feature, (3, 3), 0)
    r = len(feature) // 2
    hits = []
    for _ in range(_MAX_PEAKS):
        _, peak, _, (px, py) = cv2.minMaxLoc(scores)
        if peak < 0.82:
            return hits
        # Only suppress a tight cluster around this peak, regardless of how
        # far the surrounding context may expand later.
        scores[max(0, py - 2) : py + 3, max(0, px - 2) : px + 3] = -1
        x, y = px + r, py + r
        similarity = _appearance(reference, _crop(image, x, y, r))
        if similarity is not None:
            hits.append((min(1.0, peak) * similarity, x, y))
    # Never claim uniqueness if additional peaks could remain unchecked.
    return hits if cv2.minMaxLoc(scores)[1] < 0.82 else None


def _resolve(image, patch, hits, core):
    """Disambiguate candidates with *visible* surrounding pixels only."""
    if hits is None:
        return {"reason": "ambiguous"}
    radius = len(patch) // 2
    reference = cv2.GaussianBlur(patch, (3, 3), 0)
    matches = []
    for score, x, y in hits:
        # A repeated feature close to a border cannot lose a tie merely
        # because its surroundings were cropped out of the screenshot.
        if _bounds(image, x, y) < radius:
            return {"reason": "ambiguous"}
        similarity = _appearance(reference, _crop(image, x, y, radius))
        if similarity is not None:
            matches.append((min(score, similarity), x, y))
    if not matches:
        return {"reason": "no-match"}
    _, xs, ys = zip(*matches)
    if max(xs) - min(xs) > 3 or max(ys) - min(ys) > 3:
        return {"reason": "ambiguous"}
    score, x, y = max(matches)
    if score < 0.90:
        return {"reason": "no-match"}
    # Context breaks ties. It must not turn a small icon into a large target.
    local_radius = min(radius, core + max(6, core // 3))
    return {
        "reason": "match",
        "x": x,
        "y": y,
        "radius": max(3, min(14, local_radius // 3)),
        "score": round(score, 6),
    }


def learn_anchor(image, x: int, y: int):
    """Keep the first neighbourhood that uniquely recovers its own click.

    A larger patch can distinguish identical symbols inside different controls.
    The click is used to extract the feature and check its answer afterwards,
    never to choose among tied candidates. A score is not an outcome label.
    """
    limit = _bounds(image, x, y)
    core = _core(image, x, y, limit)
    if core is None:
        return None, None, "weak"
    hits = _candidates(image, _crop(image, x, y, core))
    if hits is None:
        return None, None, "ambiguous"
    for radius in _radii(image, x, y, core, limit):
        patch = _crop(image, x, y, radius)
        location = _resolve(image, patch, hits, core)
        if location["reason"] == "ambiguous":
            continue
        if (location.get("x"), location.get("y")) != (x, y):
            return None, None, "self-match-failed"
        desc = _descriptor(image, patch)
        if desc is None:
            return None, None, "self-match-failed"
        return desc, location, "match"
    return None, None, "ambiguous"


def locate(descriptor, current) -> dict:
    """Find a unique visual match. Radius is a comparison tolerance only."""
    if not _valid(current):
        return {"reason": "invalid-frame"}
    try:
        patch, r, context = _unpack(descriptor)
    except (ValueError, binascii.Error, cv2.error):
        return {"reason": "invalid-descriptor"}
    if list(current.shape[:2]) != descriptor["shape"]:
        return {"reason": "geometry-changed"}
    if not _context_ok(context, _context(current)):
        return {"reason": "context-changed"}
    core = _core(patch, r, r, r)
    if core is None:
        return {"reason": "weak"}
    hits = _candidates(current, _crop(patch, r, r, core))
    return _resolve(current, patch, hits, core)


def effect(before, after, x: int, y: int) -> dict:
    """Near covers the click neighbourhood even if the whole scene changes.

    Local additionally requires a concentrated effect. Neither establishes
    causality or the correctness of the underlying task.
    """
    _point(before, x, y)
    if not _valid(after) or before.shape != after.shape:
        return {"changed": False, "near": False, "local": False, "reason": "geometry-changed"}
    h, w = before.shape[:2]
    # Work at a bounded resolution. Isolated noise and tiny antialias changes
    # should not provide a positive training example.
    stride = max(1, math.ceil(max(h, w) / 1600))
    if stride > 1:
        w, h = max(1, round(w / stride)), max(1, round(h / stride))
        x, y = round(x / stride), round(y / stride)
        before = cv2.resize(before, (w, h), interpolation=cv2.INTER_AREA)
        after = cv2.resize(after, (w, h), interpolation=cv2.INTER_AREA)
    diff = cv2.absdiff(cv2.GaussianBlur(after, (3, 3), 0), cv2.GaussianBlur(before, (3, 3), 0))
    changed = cv2.inRange(diff, (0, 0, 0), (16, 16, 16)) == 0
    total = int(changed.sum())
    if total < 12:
        return {"changed": False, "near": False, "local": False, "reason": "unchanged"}
    r = max(14, min(90, round(min(h, w) * 0.14)))
    nearby = int(changed[max(0, y - r) : y + r + 1, max(0, x - r) : x + r + 1].sum())
    near = nearby >= 12
    local = near and nearby >= 0.30 * total and total <= 0.18 * h * w
    return {
        "changed": True,
        "near": near,
        "local": local,
        "reason": "local-change" if local else "nonlocal-change",
    }
