"""Observe real Playwright clicks, never launch a model."""
import asyncio
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from reflexloop_draft import DraftSession
try:
    from playwright.async_api import async_playwright
except ModuleNotFoundError:
    async_playwright = None
if async_playwright:
    from observe_agent import practice, existing_step
    from draft_practice import TITLE, HIGHEST, populate, allow


@unittest.skipUnless(async_playwright, "requires local Playwright")
class Observed(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        pw = await async_playwright().start()
        self.addAsyncCleanup(pw.stop)
        b = await pw.chromium.launch(headless=True)
        self.addAsyncCleanup(b.close)
        self.page = await b.new_page(offline=True, service_workers="block")
        await populate(self.page, 0)
        await self.audit_document()
        self.approvals = []
        self.observations = []
        self.owner = "one"

    async def audit_document(self):
        await self.page.evaluate("""() => {
            window.audit = [];
            document.addEventListener('click', e=>window.audit.push(e.isTrusted), true);
        }""")

    async def step(self, instruction, on):
        await existing_step(self.page, instruction, on)
        return {"text": "unrelated answer"}

    async def review(self, task, goal, mapping):
        self.observations.append(goal["text"])
        return await allow(task, goal, mapping)

    async def approve(self, task, goal, mapping):
        self.approvals.append(goal["text"])
        return False

    def session(self, **kwargs):
        opts = dict(scope="preview", authority=lambda: self.owner, agent_step=self.step,
                    verify_observed=self.review, approve=self.approve,
                    agent_owns_input=True, reversible_draft=True)
        return DraftSession(**{**opts, **kwargs})

    async def issue(self, session, **kwargs):
        return await session.run(self.page, instruction=HIGHEST, caption=TITLE,
                                 on=True, reuse_choice=True, **kwargs)

    async def test_requires_explicit_callbacks(self):
        for option in [dict(agent_owns_input=False), dict(verify_observed=None), dict(approve=None),
                       dict(decide=self.step), dict(allow_screenshots=True), dict(agent_step=None)]:
            with self.assertRaises(ValueError):
                self.session(**option)

    async def test_agent_click_once_and_no_local_input_on_veto(self):
        async with self.session() as session:
            for i in range(5):
                await populate(self.page, i)
                # set_content replaces the document and its listeners.
                await self.audit_document()
                r = await self.issue(session)
                self.assertEqual(r["status"], "changed" if i < 4 else "handoff", r)
                self.assertEqual(r["dispatched"], i < 4)
                self.assertEqual(await self.page.evaluate("window.audit"), [True] if i < 4 else [])
            self.assertEqual(self.approvals, ["Item-4-3"])
            self.assertEqual(self.observations, ["Item-0-1", "Item-1-3", "Item-2-0", "Item-3-2"])
            self.assertEqual(await self.page.locator("input:checked").count(), 0)

    async def test_lost_authority_after_input_is_never_a_retry(self):
        async def revoked(*args):
            await self.step(*args)
            self.owner = "another"
        async with self.session(agent_step=revoked) as session:
            result = await self.issue(session)
            self.assertEqual(result["status"], "inspect", result)
            self.assertFalse(self.observations)
            self.assertEqual(await self.page.evaluate("window.audit"), [True])
            with self.assertRaises(ValueError):
                await self.issue(session)

    async def test_timeout_after_external_input_requires_inspection(self):
        async def slow(*args):
            await self.step(*args)
            await asyncio.sleep(5)
        async with self.session(agent_step=slow) as session:
            r = await self.issue(session, dispatch_within_ms=1000)
            self.assertEqual(r["status"], "inspect", r)
            self.assertEqual(await self.page.evaluate("window.audit"), [True])
            self.assertFalse(self.observations)

    @unittest.skipUnless(sys.platform in ("darwin", "linux"), "POSIX journal")
    async def test_unverified_action_quarantines_the_journal(self):
        async def no(*args):
            return False
        with tempfile.TemporaryDirectory() as d:
            storage = dict(directory=d, domain="actions", retain_evidence=True)
            async with self.session(storage=storage, verify_observed=no) as session:
                r = await self.issue(session)
                self.assertEqual((r["status"], r["dispatched"]), ("inspect", True), r)
            async with self.session(storage=storage) as session:
                blocked = await self.issue(session)
                self.assertEqual(blocked["reason"], "draft-memory-review", blocked)
            self.assertEqual(await self.page.evaluate("window.audit"), [True])

    @unittest.skipUnless(sys.platform in ("darwin", "linux"), "POSIX journal")
    async def test_independent_pages_and_workers_match_direct_outcomes(self):
        direct = await practice(reuse=False, restart=True)
        reuse = await practice(restart=True)
        self.assertEqual([r["states"] for r in direct["records"]], [r["states"] for r in reuse["records"]])
        self.assertEqual((direct["agentSteps"], reuse["agentSteps"]), (7, 5))
        self.assertEqual([r["step"] for r in reuse["records"] if r["executor"] == "local"], [5, 7])
