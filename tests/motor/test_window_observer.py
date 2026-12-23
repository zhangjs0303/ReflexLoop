"""Offline regression tests for the single-window macOS reader.

No window enumeration, input listener, permission probe or live screenshot.
"""

import json
import platform
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

SOURCE = Path(__file__).resolve().parents[2] / "python/reflexloop/WindowObserver.swift"


class ReaderSurfaceTests(unittest.TestCase):
    def test_observer_remains_read_only_and_window_scoped(self):
        source = SOURCE.read_text()
        self.assertIn("SCContentFilter(desktopIndependentWindow: window)", source)
        self.assertIn("config.includeChildWindows = false", source)
        self.assertIn("config.capturesAudio = false", source)
        self.assertIn("CGEvent.tapCreateForPid(pid: pid", source)
        self.assertIn("options: .listenOnly", source)
        mask = re.search(r"let types: \[CGEventType\] = \[([^]]+)\]", source)
        self.assertIsNotNone(mask)
        self.assertEqual(
            [name.strip() for name in mask[1].split(",")],
            [".leftMouseDown", ".leftMouseUp", ".leftMouseDragged"],
        )
        for forbidden in (
            "CGRequest",
            "CGEvent.tapCreate(",
            ".post(",
            ".postToPid(",
            "SCContentFilter(display:",
            "CGWindowListCreateImage",
            ".title",
            "kCGWindowName",
            ".eventSourceUnixProcessID",
            ".keyDown",
            ".keyUp",
            "URLSession",
            "FileManager",
        ):
            self.assertNotIn(forbidden, source)


@unittest.skipUnless(
    platform.system() == "Darwin" and shutil.which("swiftc"), "Swift and macOS 14.2+ required"
)
class NativeObserverTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if tuple(map(int, platform.mac_ver()[0].split(".")[:2])) < (14, 2):
            raise unittest.SkipTest("macOS 14.2+ required")
        directory = tempfile.TemporaryDirectory()
        cls.addClassCleanup(directory.cleanup)
        cls.exe = Path(directory.name) / "observer"
        subprocess.run(
            ["swiftc", "-O", "-warnings-as-errors", SOURCE, "-o", cls.exe], check=True, timeout=120
        )

    def invoke(self, *args):
        return subprocess.run(
            [self.exe, *args],
            check=False,
            capture_output=True,
            text=True,
            stdin=subprocess.DEVNULL,
            timeout=10,
        )

    def test_in_memory_visibility_timing_and_png_checks(self):
        result = self.invoke("--self-test")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), {"ok": True})
        self.assertEqual(result.stderr, "")

    def test_rejects_malformed_flags_before_permission_checks(self):
        for args in (
            (),
            ("--peek",),
            ("--unexpected",),
            ("--window", "0", "--app", "org.example.test", "--seconds", "1"),
            ("--app", "org.example.test", "--app", "org.example.other"),
            ("--seconds", "0"),
            ("--seconds", "3601"),
        ):
            with self.subTest(args=args):
                result = self.invoke(*args)
                self.assertEqual(result.returncode, 2)
                self.assertEqual(result.stdout, "")
                self.assertEqual(result.stderr, "usage\n")


if __name__ == "__main__":
    unittest.main()
