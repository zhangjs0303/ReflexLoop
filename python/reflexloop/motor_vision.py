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
_MAX_PATCH = 2 * _MAX_RADIUS + 1
_GRID = (16, 12)
_PNG = b"\x89PNG\r\n\x1a\n"


def _decode(png, patch=False):
    limit = _MAX_PATCH if patch else _MAX_SIDE
    if (type(png) is not bytes or not 45 <= len(png) <= (80_000 if patch else _MAX_BYTES)
            or not png.startswith(_PNG + b"\0\0\0\rIHDR")):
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
            if binascii.crc32(memoryview(png)[pos+4:end-4]) != struct.unpack_from(">I", png, end-4)[0]:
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
        return cv2.multiply(a[:, :, :3], cv2.cvtColor(a[:, :, 3], cv2.COLOR_GRAY2BGR), scale=1/255)
    return a


def frame(png: bytes) -> np.ndarray:
    """Decode a single bounded, 8-bit PNG to uint8 BGR at its native size."""
    return _decode(png)


def _valid(a):
    return (isinstance(a, np.ndarray) and a.dtype == np.uint8 and a.ndim == 3
            and a.shape[2] == 3 and min(a.shape[:2]) >= 1 and max(a.shape[:2]) <= _MAX_SIDE
            and a.shape[0] * a.shape[1] <= _MAX_PIXELS)


def _point(a, x, y):
    if not (_valid(a) and type(x) is int and type(y) is int
            and 0 <= x < a.shape[1] and 0 <= y < a.shape[0]):
        raise ValueError("invalid-point")


def _context(a):
    # Coarse quantized tile statistics for rejecting scene changes. No full
    # screenshots, global pointer locations, or absolute match priors.
    w, h = _GRID
    thumb = cv2.resize(a, (w*5, h*5), interpolation=cv2.INTER_AREA)
    means = cv2.resize(thumb, (w, h), interpolation=cv2.INTER_AREA)
    detail = cv2.absdiff(thumb, cv2.resize(means, (w*5, h*5), interpolation=cv2.INTER_NEAREST))
    spread = cv2.resize(detail, (w, h), interpolation=cv2.INTER_AREA).max(axis=2)
    return np.dstack((means, spread)) // 8


def _context_ok(old, now):
    delta = cv2.absdiff(old, now).max(axis=2)
    # Moving an icon tends to swap two areas of colour. An added panel
    # usually changes their sum. Suppress single-bin quantization jitter.
    moved = delta >= 2
    rgb_shift = now[:, :, :3].astype(np.int16) - old[:, :, :3]
    bias = np.abs(np.where(moved[:, :, None], rgb_shift, 0).mean(axis=(0, 1))).max()
    if bias >= .55 or moved.mean() >= .26:
        return False
    return bool((np.mean(delta >= 5) < .095 and delta.mean() < 1.72)
                or (bias < .12 and np.mean(delta >= 5) < .18 and delta.mean() < 3.3))


def _tier(im, x, y, r):
    p = im[y-r:y+r+1, x-r:x+r+1]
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
    return bool(len(xx) >= max(12, r) and
                (np.any((xx-r)**2 + (yy-r)**2 <= (r*.40)**2) or
                 (xx.min() < r-2 and xx.max() > r+2 and yy.min() < r-2 and yy.max() > r+2)))


def describe(before, x: int, y: int) -> dict | None:
    """Extract a bounded anchor automatically from a demonstrated click.

    Grow until both axes are identifiable, then add a margin to retain edges.
    A blank patch, an edge-only stripe or a point too near the border abstains.
    """
    _point(before, x, y)
    h, w = before.shape[:2]
    cap = min(x, y, w-1-x, h-1-y, min(h,w)//4, _MAX_RADIUS)
    if cap < 9:
        return None
    for r in sorted({min(cap, k) for k in (10, 16, 24, 36, 52, _MAX_RADIUS)}):
        if _tier(before, x, y, r):
            break
    else:
        return None
    expanded = min(cap, r + max(6, r//3))
    # A high-contrast neighbour just outside the core can make the enlarged
    # crop one-dimensional. Keep the smaller valid anchor in that case.
    if _tier(before, x, y, expanded):
        r = expanded
    patch = before[y-r:y+r+1, x-r:x+r+1]
    ok, raw = cv2.imencode(".png", patch, [cv2.IMWRITE_PNG_COMPRESSION, 1])
    if not ok or len(raw) > 80_000:
        return None
    return {"v": 1, "shape": [h, w], "anchor": [r, r],
            "patch": base64.b64encode(raw).decode("ascii"),
            "context": base64.b64encode(_context(before)).decode("ascii")}


def _unpack(d):
    if (type(d) is not dict or set(d) != {"v", "shape", "anchor", "patch", "context"}
            or type(d["v"]) is not int or d["v"] != 1
            or any(type(d[k]) is not list or len(d[k]) != 2
                   or not all(type(i) is int for i in d[k]) for k in ("shape","anchor"))
            or type(d["patch"]) is not str or len(d["patch"]) > 107_000
            or type(d["context"]) is not str or len(d["context"]) != 1024):
        raise ValueError("invalid-descriptor")
    r, q = d["anchor"]
    if not (r == q and 9 <= r <= min(_MAX_RADIUS, min(d["shape"])//4)
            and max(d["shape"]) <= _MAX_SIDE and math.prod(d["shape"]) <= _MAX_PIXELS):
        raise ValueError("invalid-descriptor")
    p = _decode(base64.b64decode(d["patch"], validate=True), patch=True)
    ctx = np.frombuffer(base64.b64decode(d["context"], validate=True), np.uint8)
    if p.shape[:2] != (2*r+1, 2*r+1) or not _tier(p, r, r, r) or ctx.max() > 31:
        raise ValueError("invalid-descriptor")
    return p, r, ctx.reshape((_GRID[1], _GRID[0], 4))


def _refine(now, p, channel, target, x, y, pad):
    # Refine each coarse peak in the original pixels. Cross-correlation by
    # itself would accept altered saturation, a darkened modal, and recolours.
    size = p.shape[0]
    x0, y0 = max(0, x-pad), max(0, y-pad)
    window = now[y0:y+size+pad, x0:x+size+pad]
    sim = cv2.matchTemplate(cv2.extractChannel(window, channel), target, cv2.TM_CCOEFF_NORMED)
    _, score, _, (dx,dy) = cv2.minMaxLoc(sim)
    if score < .82:
        return None
    ox, oy = x0+dx, y0+dy
    candidate = now[oy:oy+size, ox:ox+size]
    diff = cv2.absdiff(cv2.GaussianBlur(candidate, (3,3), 0), cv2.GaussianBlur(p, (3,3), 0))
    mae = float(diff.mean())
    if (mae > 15 or cv2.resize(diff, (5,5), interpolation=cv2.INTER_AREA).max() > 62
            or np.mean(diff.max(axis=2) > 48) > .10):
        return None
    return (float(min(score, 1.0) * (1-mae/180)), ox+size//2, oy+size//2)


def locate(descriptor, current) -> dict:
    """Find a unique visual match. Radius is a comparison tolerance only."""
    if not _valid(current):
        return {"reason": "invalid-frame"}
    try:
        patch, r, context = _unpack(descriptor)
    except (ValueError, binascii.Error, cv2.error):
        return {"reason": "invalid-descriptor"}
    h, w = current.shape[:2]
    if [h, w] != descriptor["shape"]:
        return {"reason": "geometry-changed"}
    if not _context_ok(context, _context(current)):
        return {"reason": "context-changed"}
    channel = int(cv2.meanStdDev(patch)[1].argmax())
    target = cv2.extractChannel(patch, channel)
    size = 2*r+1
    stride = min(4, max(1, r//7), math.ceil(max(w,h)/980))
    if stride > 1:
        sw, sh = round(w/stride), round(h/stride)
        ss = round(size/stride)
        screen = cv2.resize(current, (sw, sh), interpolation=cv2.INTER_AREA)
        probe = cv2.resize(target, (ss, ss), interpolation=cv2.INTER_AREA)
        if cv2.meanStdDev(probe)[1].max() < 4:
            return {"reason": "weak"}
    else:
        screen, probe = current, target
    scores = cv2.matchTemplate(cv2.extractChannel(screen, channel), probe, cv2.TM_CCOEFF_NORMED)
    radius = max(3, min(14, r//3))
    gap = max(2, radius//stride)
    matches = []
    for _ in range(24):
        _, peak, _, (px, py) = cv2.minMaxLoc(scores)
        if peak < (.80 if stride == 1 else .57):
            break
        scores[max(0,py-gap):py+gap+1,max(0,px-gap):px+gap+1] = -1
        x = min(w-size, round(px*(w-size)/max(1,scores.shape[1]-1)))
        y = min(h-size, round(py*(h-size)/max(1,scores.shape[0]-1)))
        item = _refine(current, patch, channel, target, x, y, stride+1)
        if item:
            if any(max(abs(x-item[1]), abs(y-item[2])) > radius for _, x, y in matches):
                return {"reason": "ambiguous"}
            matches.append(item)
    else:
        # Never claim uniqueness after exhausting the candidate budget.
        return {"reason": "ambiguous"}
    if not matches or max(matches)[0] < .90:
        return {"reason": "no-match"}
    score, x, y = max(matches)
    return {"reason": "match", "x": x, "y": y, "radius": radius, "score": round(score,6)}


def effect(before, after, x: int, y: int) -> dict:
    """Near covers the click neighbourhood even if the whole scene changes.

    Local additionally requires a concentrated effect. Neither establishes
    causality or the correctness of the underlying task.
    """
    _point(before, x, y)
    if not _valid(after) or before.shape != after.shape:
        return {"changed": False, "near": False, "local": False, "reason": "geometry-changed"}
    h,w = before.shape[:2]
    # Work at a bounded resolution. Isolated noise and tiny antialias changes
    # should not provide a positive training example.
    stride = max(1, math.ceil(max(h,w)/1600))
    if stride > 1:
        w, h = max(1,round(w/stride)), max(1,round(h/stride))
        x,y = round(x/stride), round(y/stride)
        before = cv2.resize(before, (w,h), interpolation=cv2.INTER_AREA)
        after = cv2.resize(after, (w,h), interpolation=cv2.INTER_AREA)
    diff = cv2.absdiff(cv2.GaussianBlur(after, (3,3), 0), cv2.GaussianBlur(before, (3,3), 0))
    changed = cv2.inRange(diff, (0,0,0), (16,16,16)) == 0
    total = int(changed.sum())
    if total < 12:
        return {"changed": False, "near": False, "local": False, "reason": "unchanged"}
    r = max(14, min(90, round(min(h, w)*.14)))
    nearby = int(changed[max(0,y-r):y+r+1, max(0,x-r):x+r+1].sum())
    near = nearby >= 12
    local = near and nearby >= .30 * total and total <= .18 * h * w
    return {"changed": True, "near": near, "local": local,
            "reason": "local-change" if local else "nonlocal-change"}
