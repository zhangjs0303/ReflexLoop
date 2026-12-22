"""A late source must never turn an earlier destination sample into authority."""
import asyncio
import importlib.util
import sys
import unittest
from test_screen_source import Sheet
from test_switch_bridge import Host, images
from reflexloop_switch import ScreenSource


class SheetArrival(unittest.IsolatedAsyncioTestCase):
    async def test_wait_does_not_read_source_or_grant(self):
        host, sheet = Host(), Sheet()
        offered, first = False, asyncio.Event()
        samples, leases = [], []
        capture = host.capture

        def snapshot():
            if not offered:
                self.fail("early source read")
            return sheet.intent

        async def observe():
            if not offered:
                samples.append((len(host.clicks), host.reads, host.scans, sheet.captures))
                first.set()
            return await capture()

        async def ready():
            nonlocal offered
            await first.wait()
            await asyncio.sleep(.42)
            offered = True
            return 0

        source = ScreenSource(snapshot=snapshot, capture=sheet.capture, choose=sheet.choose,
                              approve=sheet.approve, recognize=sheet.recognize, columns=["Name","Value"])
        host.capture = observe
        async with host.session(row_source=source, return_lease=lambda: leases.append(1)) as session:
            out = await session.run_rows_on_arrival(ready, allow_local=True)
            self.assertEqual(out["status"], "changed", out)
            self.assertNotIn("ticket", out["leadIn"])
            self.assertGreaterEqual(len(samples), 3)
            self.assertEqual(set(samples), {(0,0,0,0)})
            self.assertEqual(leases, [])
            self.assertGreaterEqual(out["watch"]["earlierSamples"], 3)
            self.assertGreaterEqual(out["watch"]["liveSamples"], 1)
            self.assertGreaterEqual(out["watch"]["spanMs"], 300)
            self.assertAlmostEqual(out["arrivalMs"]+out["afterArrivalMs"], out["wallMs"])
            self.assertEqual((out["sourceCaptures"], out["sourceTransfers"]), (5,1))
            self.assertEqual((len(host.clicks),len(sheet.chosen),len(sheet.checked)), (1,1,1))
            duplicate = await session.run_rows()
            self.assertEqual(duplicate["reason"], "row-revision-reused")
            same = await session.run_rows_on_arrival(ready)
            self.assertEqual(same["reason"], "arrival-needs-new-visit")
            sheet.intent["revision"] += 1
            self.assertEqual((await session.run_rows())["status"], "already")

    async def test_no_source_for_missing_invalid_or_mismatched_publication(self):
        for value in (None, False, -1, 1, 2**53, "0", {}):
            with self.subTest(value=value):
                h, t = Host(), Sheet()
                async def ready():
                    return value
                async with h.session(row_source=t.source()) as session:
                    out = await session.run_rows_on_arrival(ready)
                    self.assertEqual(out["status"], "handoff", out)
                    self.assertFalse(out["dispatched"])
                    self.assertEqual((t.captures,t.ocr,t.checked,h.clicks,h.reads),(0,0,[],[],0))

    async def test_stale_observation_requires_new_window(self):
        h, t = Host(), Sheet()
        first = asyncio.Event()
        capture = h.capture
        async def observe():
            first.set()
            return await capture()
        async def ready():
            await first.wait()
            await asyncio.sleep(.39)
            return 0
        h.capture = observe
        async with h.session(row_source=t.source()) as session:
            r = await session.run_rows_on_arrival(ready, max_frames=1)
            self.assertEqual(r["status"], "changed", r)
            self.assertEqual(r["leadIn"]["samples"], 1)
            self.assertEqual(r["watch"]["earlierSamples"], 0)
            self.assertGreaterEqual(r["watch"]["liveSamples"], 4)
            self.assertGreaterEqual(r["watch"]["spanMs"], 300)

    async def test_observation_failure_cancels_producer(self):
        h, t = Host(), Sheet()
        cancelled = asyncio.Event()
        async def ready():
            try:
                await asyncio.Event().wait()
            finally:
                cancelled.set()
        captures = 0
        async def drift():
            nonlocal captures
            captures += 1
            return images[int(captures>1)], h.version
        h.capture = drift
        async with h.session(row_source=t.source()) as session:
            r = await session.run_rows_on_arrival(ready, timeout_ms=2500)
            self.assertEqual(r["reason"], "visit-frame-changed", r)
            self.assertTrue(r["closed"])
            await asyncio.wait_for(cancelled.wait(),1)
            self.assertEqual((h.clicks,t.captures), ([],0))

    async def test_source_revision_and_pixels_pinned(self):
        for when in ("decision", "commit", "post"):
            with self.subTest(when=when):
                h, t = Host(), Sheet()
                act, choose = h.act, t.choose
                async def ready():
                    return 0
                async def change(task):
                    t.intent["revision"] += 1
                    return await choose(task)
                async def switch(before, point, commit):
                    t.intent["instruction"] = "largest"
                    return await act(before, point, commit)
                if when=="decision":
                    t.choose = change
                elif when=="commit":
                    h.act = switch
                else:
                    t.fault = 5
                async with h.session(row_source=t.source()) as session:
                    r = await session.run_rows_on_arrival(ready)
                    self.assertEqual(r["status"], "handoff" if when=="decision" else "inspect", r)
                    self.assertEqual(len(h.clicks), int(when=="post"))
                    self.assertTrue(r["closed"])

    async def test_late_delivery_and_stuck_capture_do_not_extend_deadlines(self):
        for timeout in (False, True):
            with self.subTest(timeout=timeout):
                h, t = Host(), Sheet()
                first = asyncio.Event()
                capture = h.capture
                async def observe():
                    first.set()
                    await asyncio.sleep(.18)
                    return await capture()
                async def ready():
                    await first.wait()
                    if timeout:
                        await asyncio.Event().wait()
                    return 0
                h.capture = observe
                async with h.session(row_source=t.source()) as session:
                    r = await session.run_rows_on_arrival(ready, dispatch_within_ms=40, timeout_ms=450)
                    self.assertIn(r["status"], ("handoff","inspect"))
                    self.assertFalse(h.clicks)
                    self.assertFalse(t.captures)

    async def test_validate_configuration(self):
        async with Host().session() as s:
            with self.assertRaises(ValueError):
                await s.run_rows_on_arrival(lambda: None)
        async with Host().session(row_source=Sheet().source()) as s:
            for opts in (dict(ready=None),dict(ready=lambda:None,max_frames=True),
                         dict(ready=lambda:None,dispatch_within_ms=0)):
                with self.assertRaises(ValueError):
                    await s.run_rows_on_arrival(**opts)


    @unittest.skipUnless(sys.platform == "darwin" and importlib.util.find_spec("playwright"),
                         "Apple Vision and headless Chromium")
    async def test_browser_observation_does_not_replace_live_checks(self):
        from row_practice import practice
        steps = await practice(screen=True, observe=True, arrival_ms=350)
        self.assertTrue(all(r["passed"] for r in steps))
        self.assertEqual([r["step"] for r in steps if r["delivery"]["observe"]], [6,7])
        self.assertEqual(sum(r["result"]["sourceCaptures"] for r in steps), 46)
        self.assertEqual(sum(r["teacherChoices"] for r in steps), 6)
        self.assertEqual(sum(len(r["events"]) for r in steps), 8)
        for item in steps[5:7]:
            r, d = item["result"], item["delivery"]
            self.assertGreaterEqual(r["leadIn"]["samples"], 1)
            self.assertGreaterEqual(r["watch"]["liveSamples"], 1)
            self.assertGreaterEqual(r["watch"]["spanMs"], 300)
            self.assertEqual(r["choice"]["source"], "local")
            self.assertEqual(r["route"], "local")
            self.assertGreaterEqual(d["waitMs"], 349)
            self.assertAlmostEqual(d["responseMs"] + d["waitMs"], d["totalMs"])
            self.assertNotIn("ticket", r["leadIn"])


if __name__ == "__main__":
    unittest.main()
