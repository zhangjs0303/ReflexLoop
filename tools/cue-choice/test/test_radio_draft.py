"""Local browser checks for replacing a selection in an authorized group."""
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from reflexloop_draft import DraftSession
try:
    from playwright.async_api import async_playwright
except ModuleNotFoundError:
    async_playwright = None
if async_playwright:
    from draft_practice import TITLE, HIGHEST, populate, choose
    from observe_agent import practice, make_radio


@unittest.skipUnless(async_playwright, "Python Playwright required")
class RadioDraft(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        pw = await async_playwright().start()
        self.addAsyncCleanup(pw.stop)
        browser = await pw.chromium.launch(headless=True)
        self.addAsyncCleanup(browser.close)
        self.page = await browser.new_page(offline=True, service_workers="block")
        await populate(self.page, 0)
        await make_radio(self.page, 0)
        self.grants = []

    async def grant(self, task, goal, mapping):
        self.grants.append((mapping["radioGroup"], mapping["previousSelection"], goal["text"]))
        return True

    def session(self, **overrides):
        options = dict(reversible_draft=True, authority=lambda: "account", scope="queue",
                       approve=self.grant, decide=choose, radio_group="preview")
        return DraftSession(**{**options, **overrides})

    async def one(self, s, on=True):
        return await s.run(self.page, instruction=HIGHEST, caption=TITLE, on=on, reuse_choice=True)

    async def states(self):
        return await self.page.locator("input").evaluate_all("xs=>xs.map(x=>x.checked)")

    async def test_transition_and_repeat(self):
        async with self.session() as s:
            with self.assertRaises(ValueError):
                await self.one(s, False)
            for outcome in ("changed", "already"):
                r = await self.one(s)
                self.assertEqual((r["status"], r["dispatched"]), (outcome, outcome == "changed"))
                self.assertEqual(await self.states(), [False, True, False, False, True, False])
        self.assertEqual(self.grants, [("preview", "Item-0-0", "Item-0-1"),
                                       ("preview", "Item-0-1", "Item-0-1")])

    async def test_wrong_group_or_wrong_control_kind(self):
        for name in (None, "layout", "Preview"):
            async with self.session(radio_group=name) as s:
                self.assertEqual((await self.one(s))["status"], "handoff")
        self.assertEqual(self.grants, [])
        self.assertEqual(await self.states(), [True, False, False, False, True, False])

    async def test_owner_can_preserve_the_current_selection(self):
        async def deny(task, goal, mapping):
            return mapping["previousSelection"] != "Item-0-0"
        async with self.session(approve=deny) as s:
            r = await self.one(s)
            self.assertEqual((r["status"], r["dispatched"]), ("handoff", False))
            self.assertTrue(r["choice"]["veto"])
        self.assertEqual(await self.states(), [True, False, False, False, True, False])

    @unittest.skipUnless(sys.platform in ("darwin", "linux"), "local POSIX journal")
    async def test_other_group_or_checkbox_cannot_restore_the_same_record(self):
        with tempfile.TemporaryDirectory() as root:
            storage = dict(directory=root, domain="one", retain_evidence=True)
            async with self.session(storage=storage) as s:
                self.assertEqual((await self.one(s))["status"], "changed")
            for group in (None, "layout"):
                async with self.session(storage=storage, radio_group=group) as s:
                    self.assertEqual((await self.one(s))["reason"], "draft-domain-mismatch")
            async with self.session(storage=storage) as s:
                self.assertEqual((await self.one(s))["status"], "already")

    @unittest.skipUnless(sys.platform in ("darwin", "linux"), "local POSIX journal")
    async def test_seven_new_documents_and_seven_workers(self):
        a = await practice(reuse=False, restart=True, radio=True)
        b = await practice(restart=True, radio=True)
        self.assertEqual((a["agentSteps"], b["agentSteps"]), (7, 5))
        self.assertEqual([r["step"] for r in b["records"] if r["executor"] == "local"], [5, 7])
        for x, y in zip(a["records"], b["records"], strict=True):
            self.assertEqual(x["states"], y["states"])
            self.assertEqual(x["previous"], y["previous"])
            self.assertEqual(y["peers"], [True, False])
            self.assertEqual(y["states"].count(True), 1)
            self.assertFalse(y["states"][y["previous"]-1])
