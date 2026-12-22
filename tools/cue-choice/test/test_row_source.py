"""Exercise the shared rule learner through the Python owner boundary."""
import asyncio
import importlib.util
import sys
import unittest
from test_switch_bridge import Host, labels
from reflexloop_switch import RowSource


class Table:
    def __init__(self):
        self.task = dict(revision=1, instruction="preview first", on=True,
                         rows=[dict(text=name, values={"size": i, "ok": False})
                               for i, (name, *_) in enumerate(labels[0])])
        self.chosen, self.checked = [], []
        self.ok = True
        self.reply = "BASS"

    async def choose(self, task):
        self.chosen.append(task.copy())
        task["instruction"] = "untrusted edit"
        return self.reply

    async def approve(self, task, goal):
        self.checked.append((task, goal.copy()))
        goal["text"] = "untrusted edit"
        return self.ok

    def source(self):
        return RowSource(snapshot=lambda: self.task, choose=self.choose, approve=self.approve)


class SourceChecks(unittest.IsolatedAsyncioTestCase):
    async def test_one_proposal_and_one_independent_grant(self):
        t, host = Table(), Host()
        async with host.session(row_source=t.source()) as session:
            out = await session.run_rows(allow_local=True, reuse_choice=True)
            self.assertEqual(out["status"], "changed", out)
            self.assertTrue(out["choice"]["accepted"])
            self.assertEqual(t.chosen, [t.task])
            self.assertEqual(t.checked, [(t.task, {"text": "BASS", "on": True})])
            again = await session.run_rows()
            self.assertEqual(again["reason"], "row-revision-reused")
            self.assertEqual((len(t.chosen), len(t.checked), len(host.clicks)), (1, 1, 1))

    async def test_corrupt_or_ambiguous_table_is_never_offered(self):
        for key, value in [("size", 2**53), ("size", 0.5), ("size", "2026-02-29"),
                           ("ok", None), ("ok", 0), ("size", [])]:
            with self.subTest(value=value):
                t, host = Table(), Host()
                t.task["rows"][0]["values"][key] = value
                async with host.session(row_source=t.source()) as s:
                    out = await s.run_rows()
                    self.assertEqual(out["status"], "handoff", out)
                    self.assertEqual((t.chosen, t.checked, host.clicks), ([], [], []))

    async def test_decline_mismatch_and_denial(self):
        for mode in ("unknown", "nonbool", "veto", "inventory", "duplicate"):
            with self.subTest(mode=mode):
                t, host = Table(), Host()
                if mode == "unknown":
                    t.reply = "missing"
                if mode == "nonbool":
                    t.ok = 1
                if mode == "veto":
                    t.ok = False
                if mode in ("inventory", "duplicate"):
                    t.task["rows"][2]["text"] = "unknown" if mode == "inventory" else "BASS"
                async with host.session(row_source=t.source()) as s:
                    out = await s.run_rows()
                    self.assertEqual(out["status"], "handoff", out)
                    self.assertFalse(host.clicks)
                    self.assertEqual(host.reads, 0)
                    if mode in ("veto", "nonbool"):
                        self.assertEqual(out["choice"]["stage"], "frozen")
                    if mode == "inventory":
                        self.assertEqual(out["reason"], "goal-inventory-mismatch")
                    if mode in ("duplicate", "unknown"):
                        self.assertEqual(t.checked, [])

    async def test_check_entire_source_through_commit_and_after_effect(self):
        for mode in ("revision", "value", "polarity", "order", "type", "at_commit", "after"):
            with self.subTest(mode=mode):
                t, host = Table(), Host()
                apply, approve = host.act, t.approve

                async def authorize(task, goal):
                    if mode == "revision":
                        t.task["revision"] += 1
                    if mode == "value":
                        t.task["rows"][2]["values"]["size"] += 1
                    if mode == "type":
                        t.task["rows"][2]["values"]["ok"] = 0
                    if mode == "polarity":
                        t.task["on"] = False
                    if mode == "order":
                        t.task["rows"].reverse()
                    return await approve(task, goal)

                async def act(before, point, commit):
                    if mode == "at_commit":
                        t.task["instruction"] = "reverse"
                    frame = await apply(before, point, commit)
                    if mode == "after":
                        t.task["revision"] += 1
                    return frame

                t.approve, host.act = authorize, act
                async with host.session(row_source=t.source()) as s:
                    out = await s.run_rows()
                    self.assertEqual(out["status"], "inspect" if mode in ("at_commit", "after") else "handoff")
                    self.assertTrue(out["closed"])
                    self.assertEqual(len(host.clicks), int(mode == "after"))
                    self.assertEqual(out["dispatched"], mode == "after")

    async def test_slow_choice_does_not_block_observation_or_dispatch_after_expiry(self):
        t, host = Table(), Host()
        seen = asyncio.Event()
        stopped = asyncio.Event()
        capture = host.capture

        async def observe():
            seen.set()
            return await capture()

        async def delayed(task):
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                stopped.set()
                return "BASS"

        host.capture, t.choose = observe, delayed
        async with host.session(row_source=t.source()) as s:
            out = await s.run_rows(dispatch_within_ms=500, timeout_ms=1800)
            self.assertTrue(seen.is_set())
            await asyncio.wait_for(stopped.wait(), 1)
            self.assertTrue(out["closed"])
            self.assertFalse(out["dispatched"])
            self.assertEqual((t.checked, host.clicks), ([], []))

    async def test_visit_switched_during_initial_source_read(self):
        t, host = Table(), Host()
        original = t.source()
        reads = 0

        def snapshot():
            nonlocal reads
            reads += 1
            if reads == 1:
                host.visit += 1
            return t.task

        original._snapshot = snapshot
        async with host.session(row_source=original) as s:
            out = await s.run_rows()
            self.assertEqual(out["status"], "handoff")
            self.assertEqual((host.clicks, t.chosen, t.checked), ([], [], []))

    async def test_disabled_by_default(self):
        async with Host().session() as s:
            with self.assertRaises(ValueError):
                await s.run_rows()


@unittest.skipUnless(importlib.util.find_spec("playwright"), "Python Playwright")
class Practice(unittest.IsolatedAsyncioTestCase):
    async def check_routes(self, pixels):
        from row_practice import practice
        results = await practice(pixels)
        self.assertEqual([v["teacherChoices"] for v in results], [1,1,1,1,1,0,0,1,0,0])
        self.assertEqual([v["stateReads"] for v in results], [2,2,2,2,0,0,0,0,0,0])
        self.assertEqual([v["label"] for v in results[-5:]], ["Mail","Gray","Blue","Mint","Chat"])
        self.assertEqual(sum(len(v["events"]) for v in results), 8)
        self.assertEqual(results[8]["result"]["choice"]["localSinceAudit"], 3)
        self.assertTrue(all(v["passed"] and v["result"]["choice"]["accepted"] for v in results))

    async def test_headless_page(self):
        await self.check_routes(False)

    @unittest.skipUnless(sys.platform == "darwin", "Apple Vision")
    async def test_headless_page_mac_ocr(self):
        await self.check_routes(True)


if __name__ == "__main__":
    unittest.main()
