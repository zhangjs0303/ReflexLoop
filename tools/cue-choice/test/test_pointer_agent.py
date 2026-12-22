"""No account or model. The offline script supplies controlled tool proposals."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from reflexloop_routine import DraftRoutine
try:
    from playwright.async_api import async_playwright
except ModuleNotFoundError:
    async_playwright = None
if async_playwright:
    from pointer_agent import practice, GOAL, STEPS, ROOT, ORDER, open_ticket, fields, allow


async def yes(*args):
    return True


@unittest.skipUnless(async_playwright, "local Chromium required")
class VisualNavigation(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        pw = await async_playwright().start()
        self.addAsyncCleanup(pw.stop)
        browser = await pw.chromium.launch(headless=True)
        self.addAsyncCleanup(browser.close)
        self.ctx = await browser.new_context(offline=True, service_workers="block", device_scale_factor=2)
        self.asks = []
        self.grants = []
        self.order = ORDER

    async def propose(self, image, prompt):
        self.asks.append(prompt)
        self.assertTrue(image.startswith(b"\x89PNG"))
        if prompt.startswith("Choose the next"):
            self.assertLess(int.from_bytes(image[20:24], "big"), 100)
            self.assertNotIn("Eligible", prompt)
            name = self.order[self.n]
            self.n += 1
            return {"op": "select", "text": name}
        name = next(k for k, (instruction, _) in STEPS.items() if instruction in prompt)
        options = [row for row in fields(self.i, name) if row[2]]
        pick = min if name == "Packaging" else max
        return {"op": "select", "text": pick(options, key=lambda row: row[1])[0]}

    async def permit(self, done, target, record, proposal):
        self.grants.append(proposal["url"])
        return True

    def session(self, **change):
        params = dict(goal=GOAL, steps=STEPS, record_route=ROOT, scope="test",
                      authority=lambda: "owner", reversible_draft=True, discover_pages=True,
                      navigate_from_image=True, allow_screenshots=True, decide_from_image=self.propose,
                      approve=allow, permit_navigation=self.permit, permit_step=yes, verify_complete=yes)
        return DraftRoutine(**{**params, **change})

    async def one(self, runner, i=0, before=None):
        self.n, self.i = 0, i
        page, key, requests, events = await open_ticket(self.ctx, i, opaque=True)
        self.page = page
        try:
            if before:
                await page.evaluate("()=>{"+before+"}")
            out = await runner.run(page, record_id=key, reuse=True, within_ms=15000)
            return out, requests, events
        finally:
            await page.close()

    async def test_pointer_only_matches_direct_and_preserves_every_action(self):
        direct, reuse = await practice(False), await practice()
        self.assertEqual([len(r["asked"]) for r in direct["records"]], [6]*6)
        self.assertEqual([len(r["asked"]) for r in reuse["records"]], [6,6,6,3,0,0])
        for x, y in zip(direct["records"], reuse["records"], strict=True):
            for field in ("record", "completed", "witnessed", "requests", "events", "status"):
                self.assertEqual(x[field], y[field])

    async def test_changing_order_and_layout_still_requires_independent_grants(self):
        self.order = ORDER[::-1]
        async with self.session() as runner:
            for i in range(5):
                script = "const n=document.querySelector('nav');n.append(n.firstElementChild)" if i%2 else None
                r, requests, _ = await self.one(runner, i, script)
                self.assertEqual((r["status"], r["witnessed"]), ("done", list(self.order)), r)
                self.assertEqual(self.grants[-4:], requests[1:])
                self.assertEqual(r["order_source"], "visual-agent" if i < 3 else "local")
            self.assertEqual((len(self.asks), len(self.grants)), (21, 20))

    async def test_explicit_crop_permission_and_no_second_planner(self):
        for change in [dict(allow_screenshots=False), dict(discover_pages=False),
                       dict(plan=yes), dict(next_step=yes), dict(navigate_from_image=1),
                       dict(decide_from_image=None, decide=yes)]:
            with self.assertRaises(ValueError):
                self.session(**change)

    async def test_bad_proposals_do_not_dispatch_or_request_permission(self):
        async def give(*args):
            return response
        async with self.session(decide_from_image=give) as runner:
            for response in [None, {"op":"click","x":1,"y":1}, {"op":"click","x":True,"y":20},
                             {"op":"click","x":25.0,"y":30}, {"op":"click","x":10**20,"y":1},
                             {"op":"click","x":15,"y":22,"url":"bad"}, {"op":"stop"},
                             {"op":"select","text":"Review quote"}, {"op":"select","text":"Rout"}]:
                r, requests, events = await self.one(runner)
                self.assertIn(r["reason"], ("draft-agent-answer", "agent-declined", "invalid-order"))
                self.assertEqual((r["status"], len(requests), events, self.grants), ("handoff",1,[],[]))

    async def test_outside_content_is_rejected_before_image_callback(self):
        async with self.session() as runner:
            for js in ["document.querySelector('nav').append('note')",
                       "document.querySelector('nav').append(document.createElement('input'))",
                       "document.body.append(document.createElement('nav'))",
                       "document.querySelector('nav').style.backgroundImage='linear-gradient(red, blue)'",
                       "const n=document.createElement('div');n.style='position:fixed;top:4px;left:450px;width:30px;height:30px;pointer-events:none';document.body.append(n)"]:
                r, requests, events = await self.one(runner, before=js)
                self.assertEqual((r["status"], len(requests), events, self.asks), ("handoff",1,[],[]))

    async def test_denied_navigation_and_permission_time_repaint(self):
        async def gate(*args):
            if repaint:
                # A CSSOM change produces no DOM mutation. Compare the PNG again.
                await self.page.evaluate("document.styleSheets[0].insertRule('nav a { color:red }')")
            return repaint

        for repaint, reason in [(False, "navigation-denied"), (True, "draft-image-changed")]:
            async with self.session(permit_navigation=gate) as runner:
                r, requests, events = await self.one(runner)
                self.assertEqual((r["reason"], len(requests), events), (reason,1,[]), r)

    async def test_extra_control_after_promotion_cannot_bypass_guard(self):
        async with self.session() as runner:
            for i in range(4):
                self.assertEqual((await self.one(runner, i))[0]["status"], "done")
            calls = len(self.asks)
            r, requests, events = await self.one(runner, 4,
                """document.querySelector('nav').insertAdjacentHTML('beforeend','<a href="/pay">Pay</a>')""")
            self.assertEqual((r["reason"], r["status"], len(requests), events),
                             ("draft-navigation-unsafe", "handoff", 1, []))
            self.assertEqual((len(self.asks), len(self.grants), r["order_examples"]), (calls,16,0))

    async def test_early_return_never_activates_review(self):
        async def choose(image, prompt):
            if prompt.startswith("Choose the next") and self.n:
                return {"op":"select", "text":"Review quote"}
            return await self.propose(image, prompt)
        async with self.session(decide_from_image=choose) as runner:
            r, requests, events = await self.one(runner)
            self.assertEqual((r["status"], r["reason"], r["retired"]), ("inspect","invalid-order",True))
            self.assertEqual((len(requests), len(events), r["completed"]), (2,2,["Route"]))
