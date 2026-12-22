"""Data-only snapshots for one completed, discovered routine. No executable state."""
import hashlib
import json
import re

if __package__:
    from .reflexloop_draft import _check, _text
else:
    from reflexloop_draft import _check, _text

MAX_TARGETS = 32


def site_id(template):
    return hashlib.sha256(template.encode()).hexdigest()


def _pins(rows, titles, target=False):
    pins = {}
    for key, value in rows:
        tag, title, *tail = key
        _check(tuple(key) not in pins and (title is None if tag == "return" else title in titles))
        _check(len(tail) == (1 if tag == "field" else 0))
        if tag in ("route", "return", "receipt"):
            _check(_text(value))
            if tag == "route":
                _check(re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", value))
        elif target and tag == "headers":
            _check(value and all(map(_text, value)))
            value = tuple(value)
        elif target and tag == "field":
            _check(_text(tail[0]) and _text(value))
        elif target and tag == "aliases":
            value = tuple((a, b) for a, b in value)
            _check(all(_text(a) and _text(b) for a, b in value))
        elif target and tag == "groups":
            value = tuple((kind, tuple(old), tuple(new)) for kind, old, new in value)
            _check(all(kind in ("label", "checkbox", "number", "date", "flag")
                       and len(old) == len(new) and all(map(_text, old+new))
                       for kind, old, new in value))
        else:
            raise ValueError("unknown binding")
        pins[tuple(key)] = value
    _check(("return", None) in pins)
    for tag in ("route", "receipt"):
        _check(len({pins[tag, name] for name in titles}) == len(titles))
    return pins


def _count(value, limit):
    _check(type(value) is int and 0 <= value <= limit)
    return value


def restore(r, raw):
    data = json.loads(raw)
    s, titles = r._session, r._titles
    if r._fragments:
        r._fragments.restore(data.pop("fragments"))
    _check(set(data) == {"order", "uses", "samples", "ready", "source", "targets",
                         "rules", "columns", "questions", "calls"})
    order = data["order"]
    _check(order is None or tuple(sorted(order)) == titles)
    samples = [tuple(bytes.fromhex(x) for x in row) for row in data["samples"]]
    _check(len(samples) <= 3 and bool(samples) == (order is not None))
    _check(all(len(row) == len(titles) and all(len(x) == 32 for x in row) for row in samples))
    _check(all(len(set(col)) == len(samples) for col in zip(*samples)))
    uses = _count(data["uses"], 5 if len(samples) == 3 else 0)
    columns, rules = data["columns"], data["rules"]
    _check(set(columns) == set(titles) and set(rules) <= set(titles))
    _check(all(type(cols) is list and len(cols) >= 2 and all(map(_text, cols))
               for cols in columns.values()))
    _check(type(data["ready"]) is bool)
    if r._permutations and data["ready"]:
        _check(rules.keys() == columns.keys())
    for name, (fields, rule) in rules.items():
        _check(rule["op"] in ("min", "max", "only") and
               {f["column"] for f in fields} == set(columns[name][2:]))
        _check(all(f["kind"] in ("number", "date", "flag") for f in fields))
    source = _pins(data["source"], titles)
    _check(len(data["targets"]) <= MAX_TARGETS)
    targets = {key: _pins(rows, titles, True) for key, rows in data["targets"].items()}
    _check(all(re.fullmatch("[0-9a-f]{64}", key) for key in targets))
    if r._advisor:
        r._advisor._remaining = min(r._advisor.remaining, _count(data["questions"], 1000000))
    if s._deepseek:
        d = s._deepseek
        d._grants = max(d.grants, d._limit - _count(data["calls"], 1000000))
    r._order, r._samples, r._uses = tuple(order) if order else None, samples, uses
    r._rows_ready, r._columns, r._rules = data["ready"], columns, rules
    r._discovered, r._targets = source, targets
    s._segments = {name: source["route", name] for name in titles}


def dump(r):
    d = r._session._deepseek
    data = dict(order=r._order, uses=r._uses, ready=r._rows_ready,
                samples=[[x.hex() for x in row] for row in r._samples],
                columns=r._columns, rules=r._rules, source=list(r._discovered.items()),
                targets={k: list(v.items()) for k, v in r._targets.items()},
                calls=d.remaining if d else None, questions=r._advisor.remaining if r._advisor else None)
    if r._fragments:
        data["fragments"] = r._fragments.export()
    raw = json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    _check(len(raw.encode()) <= 1048576)
    return raw
