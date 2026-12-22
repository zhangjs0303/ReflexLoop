"""Offline native navigation. All URLs use Playwright fixtures, never a live account."""
import asyncio
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from reflexloop_routine import DraftRoutine

try:
    from playwright.async_api import async_playwright
except ModuleNotFoundError:
    async_playwright = None
if async_playwright:
    from journey_agent import GOAL, STEPS, ROOT, PAGES, REVIEW, ORDER, allow, open_ticket, practice


async def yes(*args):
    return True


async def decide(task):
    valid = [r for r in task["rows"] if r["values"]["Eligible"]]
    pick = min if "lowest" in task["instruction"] else max
    return pick(valid, key=lambda r: r["values"]["Score"])["text"]


@unittest.skipUnless(async_playwright, "Python Playwright required")
class Journey(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        pw = await async_playwright().start()
        self.addAsyncCleanup(pw.stop)
        browser = await pw.chromium.launch(headless=True)
        self.addAsyncCleanup(browser.close)
        self.ctx = await browser.new_context(offline=True, service_workers="block")
        self.owner = "user"
        self.plan = ORDER
        self.plans = 0

    def session(self, **change):
        async def plan(goal, captions):
            self.plans += 1
            return self.plan

        options = dict(goal=GOAL, steps=STEPS, plan=plan, permit_step=yes,
                       verify_complete=yes, scope="multi", authority=lambda: self.owner,
                       record_route=ROOT, pages=PAGES, permit_navigation=yes, review_link=REVIEW,
                       reversible_draft=True, approve=allow, decide=decide)
        return DraftRoutine(**{**options, **change})

    async def test_observed_clicks_then_local_navigation_on_fresh_records(self):
        a, b = await practice(False), await practice()
        self.assertEqual((a["plans"], a["agentSteps"]), (18, 18))
        self.assertEqual((b["plans"], b["agentSteps"]), (9, 12))
        for i, (x, y) in enumerate(zip(a["records"], b["records"], strict=True)):
            self.assertEqual(x["requests"], y["requests"])
            self.assertEqual(len(x["requests"]), 5)
            self.assertEqual(x["inputs"], y["inputs"])
            self.assertEqual([e[:3] for e in x["events"]], [e[:3] for e in y["events"]])
            self.assertEqual(y["visited"], [*ORDER, None])
            self.assertEqual(y["witnessed"], list(ORDER))
            self.assertEqual(y["status"], "done")
            self.assertEqual(y["order_source"], "local" if i >= 3 else "step-planner")
            self.assertEqual(y["agentSteps"], 0 if i >= 4 else 3)

    async def test_no_fixed_order_or_positional_navigation(self):
        self.plan = ORDER[::-1]
        async with self.session() as agent:
            for i in range(5):
                page, key, requests, events = await open_ticket(self.ctx, i)
                r = await agent.run(page, record_id=key, reuse=True)
                self.assertEqual((r["status"], r["completed"]), ("done", list(self.plan)), r)
                self.assertEqual([e[1] for e in events if e[0] == "page"], [*self.plan, REVIEW])
                self.assertEqual(requests[1].split("/")[-1], "pack")
                await page.close()
            self.assertEqual(self.plans, 3)
            self.assertTrue(all(step["source"] == "local" for step in r["steps"]))

    async def test_faults_have_different_physical_effects(self):
        for fault, reason, link_count, selections in [
            ("wrong-link", "draft-link-mismatch", 1, 1),
            ("duplicate", "draft-link-mismatch", 1, 1),
            ("lost", "draft-receipt-mismatch", 2, 1),
            ("redirect", "draft-record-mismatch", 2, 1),
            ("wrong-summary", "draft-receipt-mismatch", 4, 3),
        ]:
            with self.subTest(fault=fault):
                page, key, requests, events = await open_ticket(self.ctx, 0, fault)
                async with self.session() as agent:
                    r = await agent.run(page, record_id=key, within_ms=8000)
                    self.assertEqual((r["reason"], r["status"], r["retired"]), (reason, "inspect", True), r)
                    self.assertEqual(sum(e[0]=="page" for e in events), link_count)
                    self.assertEqual(sum(e[0]=="select" for e in events), selections)
                    self.assertEqual(r["witnessed"], list(ORDER[:2]) if selections==3 else [])
                    self.assertFalse(any("9050" in url for url in requests))
                    with self.assertRaises(ValueError):
                        await agent.run(page, record_id=key)
                await page.close()

    async def test_prior_output_change_prevents_second_click(self):
        page, key, _, events = await open_ticket(self.ctx, 0)

        async def approve(task, goal, mapping):
            if "Carrier" in task["instruction"]:
                await page.locator("#path").evaluate("el=>el.textContent='edited'")
            return True

        async with self.session(approve=approve) as agent:
            r = await agent.run(page, record_id=key)
            self.assertEqual(r["status"], "inspect")
            self.assertEqual(r["completed"], ["Route"])
            self.assertEqual(len(events), 3)
            self.assertFalse(r["steps"][-1]["dispatched"])

    async def test_wrong_initial_record_and_unexpected_prior_receipt(self):
        page, key, requests, events = await open_ticket(self.ctx, 0)
        async with self.session() as agent:
            r = await agent.run(page, record_id="8088")
            self.assertEqual(r["reason"], "draft-record-mismatch")
            await page.locator("aside").evaluate("x=>x.innerHTML='<output id=ship>previous</output>'")
            r = await agent.run(page, record_id=key)
            self.assertEqual(r["reason"], "draft-receipt-mismatch")
            self.assertEqual((self.plans, len(requests), len(events)), (0, 1, 0))

    async def test_old_link_or_form_target_cannot_be_used(self):
        for attr in ("target", "ping", "download", "onclick"):
            page, key, requests, events = await open_ticket(self.ctx, 0)
            await page.get_by_text("Route", exact=True).evaluate("(el,attr)=>el.setAttribute(attr,'')", attr)
            async with self.session() as agent:
                r = await agent.run(page, record_id=key)
                self.assertEqual(r["reason"], "draft-link-mismatch")
                self.assertEqual((len(requests), len(events)), (1, 0))
            await page.close()

    async def test_expired_navigation_and_changed_authority(self):
        for case in ("expire", "change", "deny", "edit"):
            page, key, requests, events = await open_ticket(self.ctx, 0)

            async def grant(*args):
                if case == "expire":
                    await asyncio.sleep(5)
                if case == "change":
                    self.owner = "different"
                if case == "edit":
                    await page.get_by_text("Route", exact=True).evaluate("x=>x.href='/new'")
                return case != "deny"

            async with self.session(permit_navigation=grant) as agent:
                r = await agent.run(page, record_id=key, within_ms=200 if case=="expire" else 5000)
                self.assertEqual(r["status"], "handoff")
                self.assertEqual((len(requests), len(events)), (1, 0))
            await page.close()

    async def test_stop_before_return_and_never_repeat_last_choice(self):
        async def grant(done, destination, record):
            return destination is not None

        page, key, _, events = await open_ticket(self.ctx, 0)
        async with self.session(permit_navigation=grant) as agent:
            r = await agent.run(page, record_id=key)
            self.assertEqual((r["reason"], r["status"]), ("navigation-denied", "inspect"))
            self.assertEqual(r["witnessed"], list(ORDER[:2]))
            self.assertEqual(len(events), 6)
            self.assertEqual(r["order_examples"], 0)

    async def test_step_permission_is_checked_on_destination(self):
        page, key, requests, events = await open_ticket(self.ctx, 0)
        seen = []

        async def grant(prefix, index, record):
            seen.append(page.url)
            return False

        async with self.session(permit_step=grant) as agent:
            r = await agent.run(page, record_id=key)
            self.assertEqual((r["status"], r["reason"]), ("inspect", "step-denied"))
            self.assertEqual(seen, [requests[0]+"/path"])
            self.assertEqual(events, [["page", "Route"]])

    async def test_invalid_configuration_rejected_before_launch(self):
        for patch in [dict(pages={}), dict(permit_navigation=None), dict(review_link=ORDER[0]),
                      dict(pages={**PAGES, "Route": ("../pay", "#route")}),
                      dict(pages={**PAGES, "Route": ("pack", "#route")}),
                      dict(record_route="http://console.test/records/{id}"),
                      dict(record_route="https://console.test/{id}"),
                      dict(steps={**STEPS, "Route": ("Cancel", False)})]:
            with self.assertRaises(ValueError):
                self.session(**patch)
