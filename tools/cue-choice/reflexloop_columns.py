"""Propose a field mapping from two trusted views of the same record.

No row positions, clicks or model answers are used. This is evidence of
correspondence on one record, never proof that two fields have the same units.
"""
import unicodedata


class AlignmentError(Exception):
    pass


def _require(ok, reason="reference-mismatch"):
    if not ok:
        raise AlignmentError(reason)


def _key(text):
    return " ".join(unicodedata.normalize("NFKC", text).split()).casefold()


def _table(view, columns, *, minimum=3):
    _require(view.get("ok") is True and view["mapping"] == {
        "labelColumn": columns[0], "checkColumn": columns[1]})
    rows = view["rows"]
    _require(minimum <= len(rows) <= 16 and 3 <= len(columns) <= 10)
    _require(len({_key(c) for c in columns}) == len(columns))
    _require(len({_key(r["text"]) for r in rows}) == len(rows))
    by_name = {r["text"]: r["values"] for r in rows}
    fields = set(columns[2:])
    _require(all(set(v) == fields for v in by_name.values()))
    return by_name


def align(source, target, source_names, target_names):
    """Return immutable (target, source) pairs with label and checkbox first."""
    a, b = _table(source, source_names), _table(target, target_names)
    _require(a.keys() == b.keys() and len(source_names) == len(target_names))

    def index(table, names):
        result = {}
        for name in names[2:]:
            vector = tuple(table[key][name] for key in sorted(a))
            _require(vector not in result, "reference-ambiguous")
            result[vector] = name
        return result

    left, right = index(a, source_names), index(b, target_names)
    _require(left.keys() == right.keys())
    pairs = list(zip(target_names[:2], source_names[:2]))
    for values, name in right.items():
        _require(name == left[values] or len(set(values)) >= 2, "reference-constant")
        pairs.append((name, left[values]))
    # Never reinterpret the same visible name as a different role or measure.
    overlap = set(map(_key, source_names)) & set(map(_key, target_names))
    _require(all(_key(t) == _key(s) or {_key(t), _key(s)}.isdisjoint(overlap)
                 for t, s in pairs), "reference-conflict")
    return tuple(pairs)
