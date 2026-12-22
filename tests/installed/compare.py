"""Run with the installed wheel and optional dependencies, e.g. python compare.py mac."""
import argparse
import json
import subprocess
import sys


def check(mode, reuse, direct):
    assert all(r["mode"] == mode and r["modelCalls"] == 0 for r in (reuse, direct))
    a, b = reuse["records"], direct["records"]
    assert len(a) == len(b) == (7 if mode == "browser" else 6)
    reordered = []
    for i, (left, right) in enumerate(zip(a, b, strict=True), 1):
        assert left["draft"] == right["draft"] == i
        assert right["local"] == 0
        assert left["teacher"] + left["local"] == right["teacher"]
        x, y = left["selected"], right["selected"]
        if mode == "browser":
            assert x == y
        else:
            # This screenshot goal expressly allows any section order.
            # Check each section once and compare all choices, preserving differences in the log.
            assert len(x) == len(dict(x)) == len(y) == len(dict(y)) == 7
            assert dict(x) == dict(y)
            if x != y:
                reordered.append(i)
    assert sum(r["local"] for r in a) > 0
    print(mode, "same selected values across", len(a), "drafts, different order on", reordered)


def run(mode, *options):
    return json.loads(subprocess.check_output(
        [sys.executable, "-I", "-m", "reflexloop", "demo", mode, "--json", *options], timeout=300))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["browser", "mac"])
    mode = parser.parse_args().mode
    check(mode, run(mode), run(mode, "--direct"))
