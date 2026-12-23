"""Exercise the installed observer's native packet boundary without a live tap."""

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from reflexloop import MotorMemory, motor_window


@unittest.skipUnless(sys.platform == "darwin" and shutil.which("swiftc"), "macOS Swift fixture")
class NativePipe(unittest.TestCase):
    def test_cgimage_to_local_memory_in_a_child_process(self):
        production = Path(motor_window.__file__).with_name("WindowObserver.swift")
        fixture = Path(__file__).with_name("synthetic.swift")
        with tempfile.TemporaryDirectory() as d:
            src = Path(d) / "main.swift"
            exe = Path(d) / "offline"
            src.write_text(production.read_text() + "\n" + fixture.read_text())
            subprocess.run(
                ["swiftc", "-D", "MOTOR_SYNTHETIC_TEST", "-warnings-as-errors", src, "-o", exe],
                check=True,
                timeout=120,
            )
            view = {"id": 23, "pid": 56, "app": "org.example.workspace"}
            out = StringIO()
            with (
                MotorMemory(app=view["app"], goal="test") as m,
                redirect_stdout(out),
                redirect_stderr(StringIO()),
                # Use the same synthetic millisecond clock as the Swift fixture.
                patch(
                    "reflexloop.motor_window.time.monotonic_ns",
                    side_effect=[1150000000, 3150000000, 5150000000],
                ),
            ):
                self.assertEqual(
                    motor_window._consume(exe, SimpleNamespace(seconds=20, json=True), view, m),
                    0,
                )
            events = [json.loads(line) for line in out.getvalue().splitlines()]
            self.assertEqual(
                [e["event"] for e in events],
                ["prediction", "observation"] * 2 + ["prediction", "summary"],
            )
            self.assertEqual(
                (events[-2]["kind"], events[-2]["x"], events[-2]["y"]), ("shadow", 420, 105)
            )
            self.assertEqual(
                (events[-1]["kept"], events[-1]["correct"], events[-1]["attempts"]), (2, 1, 1)
            )
            self.assertNotIn("iVBOR", out.getvalue())
            self.assertFalse(events[-1]["total"]["inputControl"])
