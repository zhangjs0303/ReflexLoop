"""Seven offline draft tickets, each with new Python, Node and Chromium processes."""
import argparse
import asyncio
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile


def replay():
    with tempfile.TemporaryDirectory(prefix="routine-") as directory:
        records = []
        for i in range(7):
            out = subprocess.check_output(
                [sys.executable, "-B", str(Path(__file__).resolve()), "--worker", str(i), directory],
                timeout=150, text=True)
            records.append(json.loads(out))
            if records[-1]["status"] != "done":
                break
        return records


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--trace", action="store_true")
    parser.add_argument("--worker", nargs=2, help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.worker:
        from agreement_agent import practice
        i, directory = args.worker
        result = asyncio.run(practice(clarify=True, worker=int(i), routine_storage=dict(
            directory=directory, domain="offline-restart-v1", retain_evidence=True, retain_schema=True)))
        record = result["records"][0]
        print(json.dumps(dict(pid=os.getpid(), questions=result["questions"], reviews=result["reviews"], **record)))
    else:
        records = replay()
        if args.trace:
            print(json.dumps(dict(teacher="offline Playwright script", modelCalls=0, records=records),
                             indent=2, ensure_ascii=False))
        else:
            for r in records:
                print(r["pid"], r["site"], r["status"], r["reason"] or "-", r["checkpoint"],
                      len(r["teacher"]), "teacher actions,", len(r["reviews"]), "field checks")
        if len(records) != 7 or not all(r["checkpoint"]["committed"] for r in records):
            raise SystemExit("incomplete offline replay")
