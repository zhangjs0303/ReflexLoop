"""Offline install checks and local examples."""

import argparse
import asyncio
import json
import shutil
import subprocess
import sys
from importlib.util import find_spec
from pathlib import Path

from . import __version__


def doctor():
    root = Path(__file__).parent
    cue = root / "_internal" / "cue"
    node = shutil.which("node")
    node_version = None
    if node:
        try:
            node_version = subprocess.check_output(
                [node, "--version"], timeout=5, text=True
            ).strip()
        except (OSError, subprocess.SubprocessError):
            node_version = "unavailable"
    required = [
        cue / "draft-port.cjs",
        cue / "switch-port.cjs",
        cue / "switch-startup.cjs",
        cue / "playwright" / "draft-dom.cjs",
        cue / "macos" / "local-ocr.swift",
        cue / "macos" / "ChecklistPreview.swift",
        root / "_internal" / "replay" / "live-history.cjs",
        root / "vision" / "harness.cjs",
        root / "vision" / "screen-only.yml",
        root / "WindowObserver.swift",
    ]
    return {
        "version": __version__,
        "python": sys.version.split()[0],
        "node": node_version,
        "motor": bool(find_spec("numpy") and find_spec("cv2")),
        "pillow": find_spec("PIL") is not None,
        "playwright": find_spec("playwright") is not None,
        "mac_swift": sys.platform == "darwin" and bool(shutil.which("swiftc")),
        "missing_files": [p.name for p in required if not p.is_file()],
    }


async def run_demo(mode, direct):
    if mode == "core":
        from .example import demo

        return await demo()
    if mode == "mac":
        from ._internal.cue.check_desktop_agent import check

        result = await check(direct=direct)
        if not result["passed"]:
            raise RuntimeError(result["records"][-1]["reason"])
        return [
            {
                "draft": i,
                "teacher": row["grants"],
                "local": len(row["events"]) - row["grants"],
                "selected": row["done"],
            }
            for i, row in enumerate(result["records"], 1)
        ]
    from ._internal.cue.draft_practice import practice

    result = await practice(reuse=not direct)
    return [
        {
            "draft": e["step"],
            "teacher": int(e["source"] == "agent"),
            "local": int(e["source"] == "local"),
            "selected": e["actual"].index(True) + 1,
        }
        for e in result["entries"]
    ]


def main():
    parser = argparse.ArgumentParser(prog="reflexloop", description=__doc__)
    parser.add_argument("--version", action="version", version=__version__)
    actions = parser.add_subparsers(dest="command", required=True)
    actions.add_parser("doctor", help="show optional dependencies and check installed assets")
    demo = actions.add_parser("demo", help="run a private synthetic example, no model calls")
    demo.add_argument("mode", choices=("core", "browser", "mac"), nargs="?", default="core")
    demo.add_argument("--direct", action="store_true", help="skip reuse for browser or mac")
    demo.add_argument("--json", action="store_true")
    from . import motor_cli

    motor_cli.setup(actions)
    args = parser.parse_args()
    if args.command == "motor":
        return motor_cli.run(args, parser)
    if args.command == "doctor":
        report = doctor()
        print(json.dumps(report, indent=2))
        return int(bool(report["missing_files"]))
    if args.mode == "core" and args.direct:
        parser.error("--direct applies to browser or mac")
    if args.mode == "browser":
        version = (doctor()["node"] or "").lstrip("v").split(".")[0]
        if not version.isdigit() or int(version) < 20:
            parser.error("browser needs Node.js 20+ on PATH")
        if find_spec("playwright") is None:
            parser.error(
                "install the browser extra, then run python -m playwright install chromium"
            )
    if args.mode == "mac":
        if sys.platform != "darwin" or not shutil.which("swiftc"):
            parser.error("mac requires macOS and Swift")
        if find_spec("PIL") is None:
            parser.error("mac requires the pixels extra or Pillow>=10")
    try:
        rows = asyncio.run(run_demo(args.mode, args.direct))
    except Exception as error:
        if args.mode == "browser" and "Executable doesn't exist" in str(error):
            parser.error("install Chromium with python -m playwright install chromium")
        raise
    if args.json:
        print(json.dumps({"mode": args.mode, "modelCalls": 0, "records": rows}))
    else:
        print(f"Offline {args.mode} demo / scripted decisions / zero model calls")
        for r in rows:
            print(f"Draft {r['draft']}: {r['teacher']} teacher, {r['local']} local")
    return 0
