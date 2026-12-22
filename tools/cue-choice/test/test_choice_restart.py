"""Restart the actual Node worker. The OCR double never makes model calls."""
import importlib.util
import sys
import tempfile
import unittest
from test_switch_bridge import Host, data
from test_screen_source import Sheet, paint


@unittest.skipUnless(sys.platform in ("darwin", "linux"), "local POSIX store")
class Restart(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.opt = dict(directory=tmp.name, domain="restart-preview", retainEvidence=True)

    def session(self, host, sheet):
        return host.session(choice_memory=self.opt, row_source=sheet.source())

    async def one(self, value, *, save=True):
        host, sheet = Host(), Sheet()
        sheet.png, sheet.scan = paint(value)
        host.show(2 if value < 1 else 0)
        async with self.session(host, sheet) as session:
            r = await session.run_rows(reuse_choice=True)
            self.assertEqual(r["status"], "changed", r)
            self.assertEqual(len(host.clicks), 1)
            if save:
                self.assertEqual(await session.save_and_close(), {"saved": True})
            return r["choice"]

    async def teach(self):
        for number, value in enumerate([2, 0, 7, -1], 1):
            c = await self.one(value)
            self.assertEqual(c["verified"], number)
        self.assertEqual(c["stage"], "ready")

    async def test_indicator_startup_failure_preserves_saved_choices(self):
        await self.teach()
        h, sheet = Host(), Sheet()
        bad = dict(directory=self.opt["directory"], domain="", retainCrops=True)
        with self.assertRaises(ValueError):
            async with h.session(memory=bad, choice_memory=self.opt, row_source=sheet.source()):
                self.fail("opened invalid indicator configuration")
        self.assertEqual((sheet.captures, h.clicks), (0, []))
        choice = await self.one(9, save=False)
        self.assertTrue(choice["rechecking"])
        self.assertEqual(choice["stage"], "ready")

    async def test_late_sheet_failure_preserves_saved_indicators(self):
        memory = dict(directory=self.opt["directory"], domain="switches", retainCrops=True)
        h = Host()
        async with h.session(memory=memory) as session:
            for i, step in enumerate(data["steps"][:3]):
                h.show(i)
                r = await session.set(step["text"], step["on"], allow_local=True)
                self.assertEqual(r["status"], "changed")
            await session.save_and_close()

        h, sheet = Host(), Sheet()
        # Distinct in Python, duplicate after the reader's NFKC normalization.
        source = sheet.source(columns=["Name", "Ｎame"])
        with self.assertRaises(ValueError):
            async with h.session(memory=memory, row_source=source):
                self.fail("opened duplicate normalized columns")
        self.assertEqual((sheet.captures, h.clicks), (0, []))
        async with h.session(memory=memory) as session:
            first = data["steps"][0]
            r = await session.set(first["text"], first["on"], allow_local=True)
            self.assertEqual((r["route"], r["stage"]), ("agent", "active"))

    async def test_partial_learning_survives_four_workers_then_requires_new_table(self):
        await self.teach()
        host, sheet = Host(), Sheet()
        async with self.session(host, sheet) as session:
            for step, (value, stage, source) in enumerate([(2, "recheck", "agent"),
                                                           (9, "ready", "agent"),
                                                           (8, "ready", "local")]):
                sheet.png, sheet.scan = paint(value)
                sheet.intent["revision"] = step
                r = await session.run_rows(reuse_choice=True)
                self.assertEqual((r["choice"]["stage"], r["choice"]["source"]), (stage, source))
            self.assertEqual((len(sheet.chosen), len(sheet.checked), len(host.clicks)), (2, 3, 1))
        self.assertEqual((await self.one(2, save=False))["verified"], 1)

    async def test_owner_mismatch_leaves_record_intact_and_disagreement_precedes_approval(self):
        await self.teach()
        host, sheet = Host(), Sheet()
        host.owner = "another account"
        with self.assertRaises(ValueError):
            async with self.session(host, sheet):
                self.fail("opened another account's evidence")
        self.assertEqual(sheet.captures, 0)
        host.owner = "one"

        async def wrong(task):
            return "LEAD"
        sheet.choose = wrong
        sheet.png, sheet.scan = paint(5)
        async with self.session(host, sheet) as session:
            r = await session.run_rows(reuse_choice=True)
            self.assertEqual((r["status"], r["choice"]["conflict"]), ("handoff", True), r)
            self.assertEqual((sheet.checked, host.clicks, host.reads), ([], [], 0))
            with self.assertRaises(ValueError):
                await session.save_and_close()

    async def test_opt_in_only_for_row_requests(self):
        host, sheet = Host(), Sheet()
        with self.assertRaises(ValueError):
            host.session(choice_memory=self.opt)
        with self.assertRaises(ValueError):
            host.session(choice_memory=self.opt, row_source=sheet.source(), always_ask=True)
        async with self.session(host, sheet) as session:
            with self.assertRaises(ValueError):
                await session.set("BASS", True)
        self.assertEqual(host.clicks, [])

    @unittest.skipUnless(sys.platform == "darwin" and importlib.util.find_spec("playwright"), "Mac OCR and Playwright")
    async def test_restart_chromium_and_worker_after_A(self):
        from row_practice import practice
        records = await practice(screen=True, restart=True)
        self.assertEqual([r["delivery"]["phase"] for r in records], ["learn"]*5 + ["resume"]*5)
        self.assertTrue(all(r["passed"] for r in records))
        self.assertEqual(sum(len(r["events"]) for r in records), 8)
        first = records[5]["result"]
        self.assertTrue(first["choice"]["rechecking"])
        self.assertEqual((first["choice"]["source"], first["route"], first["stage"]), ("agent", "agent", "active"))
        self.assertEqual([r["teacherChoices"] for r in records[5:]], [1, 0, 1, 0, 0])
        self.assertEqual([r["stateReads"] for r in records[5:]], [2, 0, 0, 0, 0])
        from compare_rows import compare
        direct = await practice(screen=True, restart=True, always_ask=True)
        summary = compare(direct, records)
        self.assertEqual(summary["matchedSteps"], 10)
        self.assertEqual(summary["reuse"]["noTeacher"], [7, 9, 10])
