"""Real offline Chromium documents, no model or account."""
import asyncio
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from reflexloop_routine import DraftRoutine
from reflexloop_draft import DraftSession
try:
    from playwright.async_api import async_playwright
except ModuleNotFoundError:
    async_playwright = None
if async_playwright:
    from routine_agent import GOAL, ORDER, ROUTE, STEPS, allow, practice, render


async def yes(*args):
    return True


async def pick(task):
    options = [r for r in task["rows"] if r["values"]["Eligible"]]
    fn = min if "lowest" in task["instruction"] else max
    return fn(options, key=lambda r: r["values"]["Score"])["text"]


@unittest.skipUnless(async_playwright, "local Python Playwright")
class Routine(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        pw = await async_playwright().start()
        self.addAsyncCleanup(pw.stop)
        browser = await pw.chromium.launch(headless=True)
        self.addAsyncCleanup(browser.close)
        self.ctx = await browser.new_context(offline=True, service_workers="block")
        self.owner = "user"
        self.order = ORDER
        self.plans = 0

    async def plan(self, goal, captions):
        self.plans += 1
        return self.order

    def workflow(self, **patch):
        opts = dict(goal=GOAL, steps=STEPS, plan=self.plan, permit_step=yes,
                    verify_complete=yes, scope="quotes", record_route=ROUTE,
                    authority=lambda: self.owner, reversible_draft=True, approve=allow, decide=pick)
        return DraftRoutine(**{**opts, **patch})

    async def ticket(self, agent, i, **options):
        page, key = await render(self.ctx, i)
        try:
            r = await agent.run(page, record_id=key, reuse=True, **options)
            return r, await page.evaluate("window.audit")
        finally:
            await page.close()

    async def test_learn_order_and_choices_separately_with_agent_clicks(self):
        a, b = await practice(False), await practice()
        self.assertEqual((a["plans"], a["agentSteps"]), (6, 18))
        self.assertEqual((b["plans"], b["agentSteps"]), (3, 12))
        self.assertEqual([r["agentSteps"] for r in b["records"]], [3, 3, 3, 3, 0, 0])
        for x, y in zip(a["records"], b["records"], strict=True):
            self.assertEqual(x["checked"], y["checked"])
            self.assertEqual(x["completed"], y["completed"])
            self.assertEqual(x["inputs"], y["inputs"])

    async def test_interrupt_before_second_step_stops_at_exact_prefix(self):
        r = (await practice(interrupt=True))["records"][-1]
        self.assertEqual((r["status"], r["reason"]), ("inspect", "draft-workflow-changed"))
        self.assertEqual(r["completed"], ["Route"])
        self.assertEqual((r["stopped_at"], r["retired"]), ("Carrier", True))
        self.assertEqual(len(r["events"]), 1)

    async def test_no_repeated_sample_and_planner_audit(self):
        async with self.workflow() as agent:
            for i, n in [(0, 1), (0, 1), (1, 2), (2, 3)]:
                r, _ = await self.ticket(agent, i)
                self.assertEqual(r["order_examples"], n, r)
            for i in (3, 4, 5, 3, 4):
                r, _ = await self.ticket(agent, i)
                self.assertEqual(r["order_source"], "local", r)
            self.order = ORDER[::-1]
            r, clicks = await self.ticket(agent, 5)
            self.assertEqual((r["status"], r["reason"], r["retired"]),
                             ("handoff", "order-disagreement", True))
            self.assertFalse(clicks)
            self.assertEqual(self.plans, 5)

    async def test_bad_plan_never_dispatches(self):
        async with self.workflow() as agent:
            for self.order in (ORDER[:2], (ORDER[0],)*3, ORDER[:2]+("Send",), None):
                r, clicks = await self.ticket(agent, 0)
                self.assertEqual(r["reason"], "invalid-order")
                self.assertFalse(clicks)

    async def test_missed_record_or_changed_future_column_before_any_click(self):
        async with self.workflow() as agent:
            r, _ = await self.ticket(agent, 0)
            self.assertEqual(r["status"], "done")
            page, key = await render(self.ctx, 1)
            r = await agent.run(page, record_id="7001", reuse=True)
            self.assertEqual(r["reason"], "draft-record-mismatch")
            await page.get_by_role("table", name="Packaging").locator("th").last.evaluate(
                "e=>e.textContent='Publish'")
            r = await agent.run(page, record_id=key, reuse=True)
            self.assertEqual(r["reason"], "workflow-columns-changed")
            self.assertEqual(self.plans, 1)
            self.assertFalse(await page.evaluate("window.audit"))

    async def test_previous_checkbox_silent_reset_during_second_approval(self):
        page, key = await render(self.ctx, 0)

        async def approve(task, *args):
            if "Carrier" in task["instruction"]:
                await page.locator("input:checked").evaluate("x=>x.checked=false")
            return True

        async with self.workflow(approve=approve) as agent:
            r = await agent.run(page, record_id=key, reuse=True)
            self.assertEqual((r["status"], r["reason"]), ("inspect", "draft-workflow-changed"))
            self.assertEqual(r["completed"], ["Route"])
            self.assertEqual(len(await page.evaluate("window.audit")), 1)
            with self.assertRaises(ValueError):
                await agent.run(page, record_id=key)

    async def test_deny_second_grant_or_last_business_check(self):
        async def first_only(order, index, key):
            return index == 0

        async def no(*args):
            return False

        for patch, n in [({"permit_step": first_only}, 1), ({"verify_complete": no}, 3)]:
            async with self.workflow(**patch) as agent:
                r, clicks = await self.ticket(agent, 0)
                self.assertEqual((r["status"], r["retired"], r["order_examples"]), ("inspect", True, 0))
                self.assertEqual(len(clicks), n)

    async def test_gap_route_change_and_return(self):
        page, key = await render(self.ctx, 0)

        async def permit(order, index, record_id):
            if index == 1:
                await page.evaluate("""() => {
                  const old=location.href;
                  history.replaceState(null,'','/elsewhere');
                  history.replaceState(null,'',old);
                }""")
            return True

        async with self.workflow(permit_step=permit) as agent:
            r = await agent.run(page, record_id=key, reuse=True)
            self.assertEqual((r["status"], r["reason"]), ("inspect", "draft-workflow-changed"))
            self.assertEqual(len(await page.evaluate("window.audit")), 1)

    async def test_changed_owner_and_deadline(self):
        async def change(*args):
            self.owner = "next"
            return True

        async def pause(*args):
            await asyncio.sleep(5)
            return ORDER

        async with self.workflow(permit_step=change) as agent:
            r, events = await self.ticket(agent, 0)
            self.assertEqual((r["reason"], r["retired"], events), ("authority-changed", True, []))
        async with self.workflow(plan=pause) as agent:
            r, events = await self.ticket(agent, 0, within_ms=250)
            self.assertEqual((r["reason"], events), ("deadline", []))

    async def test_cancellation_and_lock_exclude_second_session(self):
        page, key = await render(self.ctx, 0)
        ready = asyncio.Event()

        async def waiting(order, index, record_id):
            if index == 1:
                ready.set()
                await asyncio.Event().wait()
            return True

        async with self.workflow(permit_step=waiting) as agent:
            task = asyncio.create_task(agent.run(page, record_id=key))
            await asyncio.wait_for(ready.wait(), 5)
            async with DraftSession(scope="two", authority=lambda: "u", approve=yes,
                                    reversible_draft=True, decide=pick) as other:
                with self.assertRaises(ValueError):
                    await other.run(page, caption="Carrier", instruction="Take", on=True)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            self.assertEqual(len(await page.evaluate("window.audit")), 1)
            with self.assertRaises(ValueError):
                await agent.run(page, record_id=key)

    async def test_visual_teacher_sees_separate_crops_then_stops(self):
        calls = []

        async def see(png, goal):
            calls.append(goal)
            self.assertTrue(png.startswith(b"\x89PNG"))
            name = next(k for k in STEPS if k in goal)
            return {"op": "select", "text": f"{name}-{ticket+1}-{[2,4,1,3,4][ticket]}"}

        async with self.workflow(decide=None, decide_from_image=see, allow_screenshots=True) as agent:
            for ticket in range(5):
                r, events = await self.ticket(agent, ticket)
                self.assertEqual(r["status"], "done", r)
                self.assertEqual(len(events), 3)
                self.assertEqual(len(calls), min(ticket+1, 4)*3)

    async def test_noop_cannot_promote_and_exact_url_mode_works(self):
        page, key = await render(self.ctx, 0)
        async with self.workflow(record_route=None, exact_url=page.url) as agent:
            r = await agent.run(page, reuse=True)
            self.assertEqual(r["order_examples"], 1)
            r = await agent.run(page, reuse=True)
            self.assertEqual(r["order_examples"], 0)
            self.assertEqual([s["status"] for s in r["steps"]], ["already"]*3)
            self.assertEqual(len(await page.evaluate("window.audit")), 3)

    async def test_incremental_planner_learns_only_completed_order(self):
        d = await practice(incremental=True)
        self.assertEqual([r["plans"] for r in d["records"]], [3, 3, 3, 0, 0, 0])
        self.assertEqual([r["agentSteps"] for r in d["records"]], [3, 3, 3, 3, 0, 0])
        self.assertTrue(all(r["completed"] == list(ORDER) for r in d["records"]))

    async def test_next_step_sees_only_live_prefix_and_duplicate_entry_stops(self):
        seen = []

        async def repeated(goal, done, available):
            seen.append((done, available))
            return ORDER[0]

        with self.assertRaises(ValueError):
            self.workflow(next_step=repeated)
        async with self.workflow(plan=None, next_step=repeated) as agent:
            r, events = await self.ticket(agent, 0)
            self.assertEqual(seen, [((), tuple(sorted(STEPS))), (ORDER[:1], tuple(sorted(ORDER[1:])))])
            self.assertEqual((r["status"], r["reason"], len(events)), ("inspect", "invalid-order", 1))
            self.assertEqual(r["completed"], list(ORDER[:1]))
