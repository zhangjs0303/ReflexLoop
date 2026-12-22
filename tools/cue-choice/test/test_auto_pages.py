"""Offline regressions for learning cross-document bindings without a page map."""
import sys
from pathlib import Path
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from reflexloop_routine import DraftRoutine
try:
    from playwright.async_api import async_playwright
except ModuleNotFoundError:
    async_playwright = None
if async_playwright:
    from journey_agent import open_ticket, practice, GOAL, ORDER, ROOT, STEPS, allow


async def yes(*args):
    return True


@unittest.skipUnless(async_playwright, "local Chromium required")
class PageDiscovery(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        pw = await async_playwright().start()
        self.addAsyncCleanup(pw.stop)
        browser = await pw.chromium.launch(headless=True)
        self.addAsyncCleanup(browser.close)
        self.ctx = await browser.new_context(offline=True, service_workers="block")
        self.order = ORDER
        self.proposals = []
        self.plans = self.choices = 0

    def session(self, **change):
        async def decide(task):
            self.choices += 1
            rows = [r for r in task["rows"] if r["values"]["Eligible"]]
            pick = min if "lowest" in task["instruction"] else max
            return pick(rows, key=lambda r: r["values"]["Score"])["text"]

        async def plan(goal, names):
            self.plans += 1
            return self.order

        async def authorize(done, title, key, link):
            self.proposals.append((done, title, key, dict(link)))
            return True

        options = dict(goal=GOAL, steps=STEPS, plan=plan, permit_step=yes,
                       verify_complete=yes, scope="queue", authority=lambda: "one",
                       record_route=ROOT, discover_pages=True, permit_navigation=authorize,
                       reversible_draft=True, approve=allow, decide=decide)
        return DraftRoutine(**{**options, **change})

    async def ticket(self, runner, i=0, fault=None):
        page, key, requests, events = await open_ticket(self.ctx, i, fault, opaque=True)
        try:
            out = await runner.run(page, record_id=key, reuse=True, within_ms=10000)
            return out, requests, events
        finally:
            await page.close()

    async def test_same_documents_same_actions_with_or_without_bindings(self):
        manual = await practice(opaque=True)
        inferred = await practice(opaque=True, discover=True)
        for x, y in zip(manual["records"], inferred["records"], strict=True):
            for k in ("record", "plans", "agentSteps", "inputs", "requests", "events", "status",
                      "completed", "witnessed", "steps", "order_examples", "order_source"):
                self.assertEqual(x[k], y[k])
            self.assertEqual(y["discovery"], {"accepted": True, "destinations": 3, "receipts": 3})

    async def test_fresh_navigation_approval_after_promotion_in_reverse_order(self):
        self.order = ORDER[::-1]
        async with self.session() as runner:
            for i in range(5):
                r, requests, events = await self.ticket(runner, i)
                self.assertEqual(r["status"], "done", r)
                self.assertEqual(r["completed"], list(self.order))
                self.assertEqual([p[3]["url"] for p in self.proposals[-4:]], requests[1:])
                self.assertEqual([p[3]["label"] for p in self.proposals[-4:]],
                                 [e[1] for e in events if e[0] == "page"])
            self.assertEqual((len(self.proposals), self.plans, self.choices), (20, 3, 12))

    async def test_approval_sees_the_exact_proposal_before_any_navigation(self):
        seen = []

        async def deny(done, title, record, proposal):
            seen.append((done, title, record, dict(proposal)))
            with self.assertRaises(TypeError):
                proposal["url"] = "no"
            return False

        async with self.session(permit_navigation=deny) as runner:
            r, requests, events = await self.ticket(runner)
            self.assertEqual(seen, [((), "Route", "7001", {"label": "Route", "url": requests[0]+"/path"})])
            self.assertEqual((r["reason"], len(requests), events), ("navigation-denied", 1, []))
            self.assertFalse(r["discovery"]["accepted"])

    async def test_home_drift_stops_before_the_first_click(self):
        async with self.session() as runner:
            for i in range(4):
                self.assertEqual((await self.ticket(runner, i))[0]["status"], "done")
            prior = len(self.proposals)
            r, requests, events = await self.ticket(runner, 4, "moved")
            self.assertEqual((r["reason"], r["status"], events, len(requests)),
                             ("draft-binding-changed", "handoff", [], 1))
            self.assertEqual(len(self.proposals), prior)

    async def test_changed_or_ambiguous_receipt_never_becomes_a_new_binding(self):
        for fault, code, clicks in [("renamed", "draft-binding-changed", 1),
                                    ("ambiguous", "draft-discovery-ambiguous", 2),
                                    ("lost", "draft-receipt-mismatch", 1),
                                    ("wrong-summary", "draft-receipt-mismatch", 3)]:
            async with self.session() as runner:
                self.assertEqual((await self.ticket(runner))[0]["status"], "done")
                r, _, events = await self.ticket(runner, 1, fault)
                self.assertEqual((r["status"], r["reason"], r["retired"]), ("inspect", code, True))
                self.assertEqual(sum(e[0]=="select" for e in events), clicks)
                self.assertFalse(r["discovery"]["accepted"])

    async def test_aliases_hidden_links_and_unexpected_outputs_do_not_teach(self):
        cases = [
            "const a=document.querySelector('a');a.after(a.cloneNode(true))",
            "document.querySelector('a').hidden=true",
            "document.querySelector('a').href+='/deeper'",
            "document.querySelector('a').href+='?action=pay'",
            "document.querySelector('a').href='https://wrong.test/path'",
            "document.querySelector('aside').innerHTML='<output id=stale>old</output>'",
        ]
        async with self.session() as runner:
            for script in cases:
                page, key, requests, events = await open_ticket(self.ctx, 0)
                await page.evaluate("()=>{"+script+"}")
                result = await runner.run(page, record_id=key, reuse=True)
                self.assertEqual((result["status"], len(requests), events), ("handoff", 1, []))
                await page.close()
        self.assertEqual((self.plans, self.choices, self.proposals), (0, 0, []))

    async def test_link_changed_during_permission_check(self):
        page, key, requests, events = await open_ticket(self.ctx, 0)

        async def changed(*args):
            await page.get_by_text("Route", exact=True).evaluate("el=>el.href='/other'")
            return True

        async with self.session(permit_navigation=changed) as runner:
            r = await runner.run(page, record_id=key)
            self.assertEqual((r["reason"], len(requests), events), ("draft-workflow-changed", 1, []))

    async def test_explicit_discovery_and_full_owner_policy_required(self):
        for patch in (dict(discover_pages=1), dict(review_link="review"), dict(pages={}),
                      dict(permit_navigation=None), dict(record_route=None, exact_url="about:blank")):
            with self.assertRaises(ValueError):
                self.session(**patch)
