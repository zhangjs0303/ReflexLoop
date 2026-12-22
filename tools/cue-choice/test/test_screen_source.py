"""Independent source PNG and destination tests. No external model or system input."""
import asyncio
import importlib.util
import struct
import sys
import unittest
import zlib
from test_switch_bridge import Host, labels
from reflexloop_switch import ScreenSource


def paint(value=2):
    # Stand-in glyphs with different ink. The OCR test double is independent
    # of the production segmenter. The macOS test below uses real Canvas text.
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    width, height = 300, 240
    raw = bytearray((b"\0" + b"\xff" * (3*width)) * height)
    lines = []
    cells = [("Name", "Value")] + [(row[0], str(n)) for row, n in zip(labels[0], (1, value, 3, 4))]
    for i, row in enumerate(cells):
        for j, text in enumerate(row):
            x, y = 20+j*150, 12+i*45
            ink = bytes(ord(text[t % len(text)]) for t in range(54)) * 3
            for v in range(y, y+20):
                k = v * (width*3+1) + 1 + x*3
                raw[k:k+len(ink)] = ink
            lines.append(dict(text=text, confidence=1, x=x, y=y, width=54, height=20))
    png = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
           + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))
    return png, dict(width=width, height=height, lines=lines[::-1])


class Sheet:
    def __init__(self):
        self.png, self.scan = paint()
        self.intent = dict(revision=0, instruction="smallest", on=True)
        self.captures = self.ocr = 0
        self.chosen, self.checked = [], []
        self.fault = None

    async def capture(self):
        self.captures += 1
        if self.captures == self.fault:
            return paint(9)[0]
        return self.png

    async def recognize(self, png):
        self.ocr += 1
        return self.scan

    async def choose(self, task):
        self.chosen.append(task)
        return min(task["rows"], key=lambda r: r["values"]["Value"])["text"]

    async def approve(self, task, goal):
        self.checked.append((task, goal))
        return True

    def source(self, **opts):
        return ScreenSource(snapshot=lambda: self.intent, capture=self.capture,
                            choose=self.choose, approve=self.approve, **{
                                "columns": ["Name", "Value"], "reuse_cells": True,
                                "recognize": self.recognize, **opts})


class Screens(unittest.IsolatedAsyncioTestCase):
    async def test_no_structured_rows_and_no_implicit_input(self):
        h, t = Host(), Sheet()
        async with h.session(row_source=t.source()) as session:
            a = await session.run_rows()
            self.assertEqual(a["status"], "changed", a)
            self.assertEqual((a["sheet"]["captures"], a["sourceCaptures"]), (4, 5))
            self.assertEqual(t.chosen[0], t.checked[0][0])
            self.assertEqual([row["values"]["Value"] for row in t.chosen[0]["rows"]], [1, 2, 3, 4])
            self.assertNotIn("rows", t.intent)
            t.intent["revision"] += 1
            b = await session.run_rows()
            self.assertEqual(b["status"], "already", b)
            self.assertEqual((b["sheet"]["hits"], b["sheet"]["ocr"]), (10, False))
            self.assertEqual((a["sourceTransfers"], b["sourceTransfers"]), (1, 1))
            self.assertEqual((t.ocr, t.captures, len(h.clicks)), (1, 8, 1))

    async def test_pixel_change_without_revision_increment(self):
        for point in (2, 3, 4, 5):
            with self.subTest(source_read=point):
                h, t = Host(), Sheet()
                t.fault = point
                async with h.session(row_source=t.source()) as session:
                    out = await session.run_rows()
                    self.assertEqual(out["status"], "inspect" if point == 5 else "handoff", out)
                    self.assertEqual(out["dispatched"], point == 5)
                    self.assertEqual(len(h.clicks), int(point == 5))
                    self.assertEqual(out["sourceCaptures"], point)
                    self.assertEqual(out["sourceTransfers"], 1 if point == 4 else 2)
                    if point == 2:
                        self.assertFalse(t.chosen)
                    if point >= 4:
                        self.assertTrue(out["closed"])

    async def test_live_revision_changes_at_commit(self):
        h, t = Host(), Sheet()
        act = h.act

        async def change(before, point, commit):
            t.intent["revision"] += 1
            return await act(before, point, commit)

        h.act = change
        async with h.session(row_source=t.source()) as session:
            out = await session.run_rows()
            self.assertEqual(out["status"], "inspect")
            self.assertFalse(out["dispatched"])
            self.assertFalse(h.clicks)

    async def test_no_row_injection_or_weak_recognition(self):
        for mode in ("injection", "weak", "missing", "renamed", "inventory"):
            with self.subTest(mode=mode):
                h, t = Host(), Sheet()
                lines = t.scan["lines"]
                if mode == "injection":
                    t.intent["rows"] = []
                elif mode == "weak":
                    lines[0]["confidence"] = .6
                elif mode == "missing":
                    lines.pop()
                elif mode == "inventory":
                    next(l for l in lines if l["text"] == "WAVE")["text"] = "OTHER"
                else:
                    next(l for l in lines if l["text"] == "Value")["text"] = "Price"
                async with h.session(row_source=t.source()) as session:
                    out = await session.run_rows()
                    self.assertEqual(out["status"], "handoff", out)
                    self.assertFalse(h.clicks)
                    if mode == "inventory":
                        self.assertEqual(out["reason"], "goal-inventory-mismatch")
                    else:
                        self.assertFalse(t.chosen)

    async def test_failed_read_clear_and_no_retry(self):
        h, t = Host(), Sheet()
        async with h.session(row_source=t.source()) as session:
            self.assertEqual((await session.run_rows())["status"], "changed")
            t.intent["revision"] += 1
            t.fault = t.captures + 2
            self.assertEqual((await session.run_rows())["status"], "handoff")
            duplicate = await session.run_rows()
            self.assertEqual(duplicate["reason"], "row-revision-reused")
            t.intent["revision"] += 1
            again = await session.run_rows()
            self.assertEqual(again["sheet"]["hits"], 0)
            self.assertEqual((t.ocr, len(h.clicks)), (2, 1))

    async def test_timeout_closes_reader(self):
        h, t = Host(), Sheet()

        async def stuck(png):
            await asyncio.Event().wait()

        async with h.session(row_source=t.source(recognize=stuck)) as session:
            out = await session.run_rows(timeout_ms=300)
            self.assertTrue(out["closed"])
            self.assertFalse(h.clicks)
            self.assertFalse(t.chosen)

    async def test_bad_configuration(self):
        with self.assertRaises(ValueError):
            Host().session(row_source=Sheet().source(parallel_views=True))
        for options in (dict(columns=["A"]), dict(columns=["Name", "name"]), dict(reuse_cells=1),
                        dict(mac_ocr="auto"), dict(recognize=None), dict(reuse_parts="yes"),
                        dict(reuse_cells=False, reuse_parts=True)):
            with self.assertRaises(ValueError):
                Sheet().source(**options)

    @unittest.skipUnless(sys.platform == "darwin" and importlib.util.find_spec("playwright"),
                         "Apple Vision and Python Playwright")
    async def test_two_real_ocr_workers_and_browser(self):
        from row_practice import practice
        rows = await practice(screen=True)
        self.assertEqual(len(rows), 10)
        self.assertTrue(all(r["passed"] and r["result"]["sheet"]["parallelViews"] for r in rows))
        self.assertEqual([r["teacherChoices"] for r in rows], [1,1,1,1,1,0,0,1,0,0])
        self.assertEqual([r["step"] for r in rows if not r["result"]["sheet"]["ocr"]], [3,4,5,8])
        self.assertEqual(sum(len(r["events"]) for r in rows), 8)
        self.assertEqual(rows[8]["result"]["choice"]["localSinceAudit"], 3)


    @unittest.skipUnless(sys.platform == "darwin" and importlib.util.find_spec("playwright"),
                         "Apple Vision and Python Playwright")
    async def test_numeric_parts_require_a_checked_prediction_and_live_inputs(self):
        from row_practice import practice
        rows = await practice(screen=True, reuse_parts=True)
        self.assertTrue(all(x["passed"] for x in rows))
        self.assertEqual([x["teacherChoices"] for x in rows], [1,1,1,1,1,0,0,1,0,0])
        self.assertEqual(sum(x["result"]["sourceCaptures"] for x in rows), 46)
        self.assertEqual(sum(len(x["events"]) for x in rows), 8)
        verified = False
        for item in rows:
            s = item["result"]["sheet"]
            if s["parts"]["composed"]:
                self.assertTrue(verified)
                self.assertFalse(s["ocr"])
                self.assertEqual(s["parts"]["composed"] + s["hits"], s["cells"])
            if s["parts"]["checked"]:
                self.assertTrue(s["ocr"])
                verified = True
        # Font rasterization may differ on other systems. The exact strip
        # and rejection cases are separately tested with generated ink.
        self.assertTrue(all(r["result"]["sheet"]["ocr"] for r in rows[:2]))


if __name__ == "__main__":
    unittest.main()
