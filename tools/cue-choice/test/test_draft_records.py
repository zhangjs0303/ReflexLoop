"""Record navigation is always intercepted. No live site, credentials or model."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from reflexloop_draft import DraftSession

try:
    from playwright.async_api import async_playwright
except ModuleNotFoundError:
    async_playwright = None
if async_playwright:
    from relative_agent import TITLE, NEXT, ROUTE, CASES, practice, render, existing_step


@unittest.skipUnless(async_playwright, "local Python Playwright")
class Records(unittest.IsolatedAsyncioTestCase):
    @unittest.skipUnless(sys.platform in ("darwin", "linux"), "POSIX storage")
    async def test_record_variation_and_exact_default_across_fresh_workers(self):
        separate = await practice(records_mode=True, exact=True, restart=True)
        grouped = await practice(records_mode=True, restart=True)
        self.assertEqual(len({r["record"] for r in grouped["records"]}), 8)
        self.assertTrue(all(r["memory"] == "new" for r in separate["records"]))
        self.assertEqual([r["step"] for r in grouped["records"] if r["memory"] == "new"], [1, 7])
        self.assertEqual([r["step"] for r in grouped["records"] if r["executor"] == "local"], [5, 6, 8])
        self.assertEqual((separate["agentSteps"], grouped["agentSteps"]), (8, 5))
        for a, b in zip(separate["records"], grouped["records"], strict=True):
            for field in ("record", "instruction", "scores", "eligible", "start", "selected"):
                self.assertEqual(a[field], b[field])

    async def page(self):
        pw = await async_playwright().start()
        self.addAsyncCleanup(pw.stop)
        browser = await pw.chromium.launch(headless=True)
        self.addAsyncCleanup(browser.close)
        page = await browser.new_page(offline=True, service_workers="block")
        await render(page, *CASES[0][:3], record_id="27")
        return page

    def options(self):
        return dict(scope="queue", authority=lambda: "user", reversible_draft=True,
                    radio_group="preview", relative_choice=True, record_route=ROUTE)

    async def test_bad_id_cannot_arm_existing_agent_or_teach(self):
        page = await self.page()
        calls, grants = [], []

        async def step(instruction, on):
            calls.append(instruction)
            await existing_step(page, instruction, on)

        async def verify(task, goal, mapping):
            grants.append(mapping["recordId"])
            return "recordId" not in task and mapping["previousSelection"] == "A-1"

        async with DraftSession(**self.options(), agent_step=step, agent_owns_input=True,
                                verify_observed=verify, approve=verify) as session:
            args = dict(caption=TITLE, instruction=NEXT, on=True, reuse_choice=True)
            with self.assertRaises(ValueError):
                await session.run(page, **args)
            for record, error in [("28", "draft-record-mismatch"), ("27#x", "draft-record-invalid")]:
                r = await session.run(page, **args, record_id=record)
                self.assertEqual((r["status"], r["reason"], r["executor"]), ("handoff", error, "none"))
            self.assertFalse(calls or grants or await page.evaluate("window.audit"))
            r = await session.run(page, **args, record_id="27")
            self.assertEqual((r["status"], r["memory"]), ("changed", "new"))
            self.assertEqual((calls, grants), ([NEXT], ["27"]))

    async def test_revoked_authority_during_approval_stops_input(self):
        page = await self.page()
        owner = ["user"]

        async def approve(task, goal, mapping):
            owner[0] = "other"
            return True

        async def decide(task):
            return "A-3"

        async with DraftSession(**{**self.options(), "authority": lambda: owner[0]},
                                approve=approve, decide=decide) as session:
            r = await session.run(page, caption=TITLE, record_id="27", instruction=NEXT, on=True)
            self.assertEqual((r["status"], r["retired"]), ("handoff", True))
            self.assertFalse(await page.evaluate("window.audit"))

    async def test_route_id_pair_cannot_downgrade_to_implicit_group(self):
        page = await self.page()
        opts = {**self.options(), "approve": lambda *_: True, "decide": lambda *_: ""}
        for bad in (True, "", "https://queue.test/records/", ROUTE + "/{id}"):
            with self.assertRaises(ValueError):
                DraftSession(**{**opts, "record_route": bad})
        async with DraftSession(**{**opts, "record_route": None}) as session:
            with self.assertRaises(ValueError):
                await session.run(page, caption=TITLE, record_id="27", instruction=NEXT, on=True)
        self.assertFalse(await page.evaluate("window.audit"))
