"""Offline integration tests. Requires Python Playwright and local Chromium."""
import asyncio
import struct
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from reflexloop_draft import DraftSession
try:
    from playwright.async_api import async_playwright
except ModuleNotFoundError:
    async_playwright = None
if async_playwright:
    from draft_practice import CASES, HIGHEST, TITLE, choose, populate, practice, allow


@unittest.skipUnless(async_playwright, "Python Playwright required")
class Bridge(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.pw = await async_playwright().start()
        self.addAsyncCleanup(self.pw.stop)
        self.browser = await self.pw.chromium.launch(headless=True)
        self.addAsyncCleanup(self.browser.close)
        self.page = await self.browser.new_page(offline=True, service_workers="block")
        self.authority = "workflow-user"
        await populate(self.page, 0)

    def session(self, **kwargs):
        options = dict(scope="queue", authority=lambda: self.authority,
                       reversible_draft=True, decide=choose, approve=allow)
        return DraftSession(**{**options, **kwargs})

    async def run_one(self, session, **kwargs):
        return await session.run(self.page, caption=TITLE, instruction=HIGHEST,
                                 on=True, reuse_choice=True, **kwargs)

    async def untouched(self):
        self.assertEqual(await self.page.locator("input:checked").count(), 0)

    async def test_native_already_and_fresh_owner_grant(self):
        grants = []

        async def check(task, goal, mapping):
            grants.append(goal["text"])
            return await allow(task, goal, mapping)

        async with self.session(approve=check) as session:
            first = await self.run_one(session)
            self.assertEqual(first["status"], "changed")
            self.assertGreaterEqual(first["hostMs"], first["wallMs"])
            self.assertEqual((await self.run_one(session))["status"], "already")
        self.assertEqual(grants, ["Item-0-1"] * 2)
        self.assertFalse(self.page.is_closed())

    async def test_without_draft_or_screenshot_authorization(self):
        with self.assertRaises(ValueError):
            self.session(reversible_draft=False)
        with self.assertRaises(ValueError):
            self.session(decide=None, decide_from_image=choose)
        with self.assertRaises(ValueError):
            self.session(allow_screenshots=True)
        with self.assertRaises(ValueError):
            self.session(approve=None)
        await self.untouched()

    async def test_owner_revoked_while_waiting(self):
        async def change(task, goal, mapping):
            self.authority = "another"
            return True

        async with self.session(approve=change) as session:
            result = await self.run_one(session)
            self.assertEqual(result["status"], "handoff")
            self.assertTrue(result["retired"])
            with self.assertRaises(ValueError):
                await self.run_one(session)
        await self.untouched()

    async def test_page_edit_during_decision_is_caught_in_renderer(self):
        async def edit(task):
            await self.page.locator("tbody tr").first.locator("td").nth(1).evaluate(
                "td=>{const s=td.textContent;td.textContent='77';td.textContent=s}")
            return await choose(task)

        async with self.session(decide=edit) as session:
            result = await self.run_one(session)
            self.assertEqual(result["status"], "handoff")
            self.assertEqual(result["reason"], "draft-changed")
        await self.untouched()

    async def test_late_decision_never_clicks(self):
        async def slow(task):
            await asyncio.sleep(.4)
            return await choose(task)

        async with self.session(decide=slow) as session:
            result = await self.run_one(session, dispatch_within_ms=180)
            self.assertEqual(result["status"], "handoff")
            self.assertEqual(result["reason"], "dispatch-expired")
        await self.untouched()

    async def test_cancellation_releases_page_and_stops_old_session(self):
        entered = asyncio.Event()

        async def slow(task):
            entered.set()
            await asyncio.Event().wait()

        async with self.session(decide=slow) as session, self.session() as other:
            request = asyncio.create_task(self.run_one(session))
            await asyncio.wait_for(entered.wait(), timeout=3)
            with self.assertRaises(ValueError):
                await self.run_one(other)
            request.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await request
            await self.untouched()
            self.assertEqual((await self.run_one(other))["status"], "changed")

    async def test_suppressed_cancellation_never_gets_a_reply_path(self):
        entered, release = asyncio.Event(), asyncio.Event()
        grants = []

        async def stubborn(task):
            entered.set()
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                await release.wait()
                return await choose(task)

        async def policy(*args):
            grants.append(True)
            return True

        async with self.session(decide=stubborn, approve=policy) as session:
            future = asyncio.create_task(self.run_one(session))
            await asyncio.wait_for(entered.wait(), timeout=3)
            try:
                future.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await asyncio.wait_for(future, timeout=2)
            finally:
                release.set()
        await asyncio.sleep(0)
        self.assertEqual(grants, [])
        await self.untouched()

    async def test_effect_not_confirmed_stops_all_retries(self):
        await self.page.evaluate("()=>document.addEventListener('click',e=>e.preventDefault(),{once:true})")
        async with self.session() as session:
            result = await self.run_one(session)
            self.assertEqual(result["status"], "inspect")
            with self.assertRaises(ValueError):
                await self.run_one(session)
        await self.untouched()

    async def test_teacher_returns_label_outside_the_table(self):
        async def other(task):
            return "Outside"
        async with self.session(decide=other) as session:
            result = await self.run_one(session)
            self.assertEqual(result["status"], "handoff")
        await self.untouched()

    async def test_image_teacher_only_receives_crops_and_skips_known_choice(self):
        received = []
        checks = []

        async def image(png, goal):
            width, height = struct.unpack(">II", png[16:24])
            received.append((width, height, goal, png[:8]))
            k = len(received)-1
            return {"op": "select", "text": f"Item-{k}-{CASES[k][-1]}"}

        async def check(task, goal, mapping):
            checks.append(mapping["checkColumn"])
            return await allow(task, goal, mapping)

        async with self.session(decide=None, decide_from_image=image,
                                allow_screenshots=True, approve=check) as session:
            for k in range(5):
                page = await self.browser.new_page(offline=True)
                await populate(page, k)
                result = await session.run(page, caption=TITLE, instruction=HIGHEST,
                                           on=True, reuse_choice=True)
                self.assertEqual(result["status"], "changed", result)
                self.assertEqual(result["visual"]["captures"], 2 if k < 4 else 0)
                self.assertEqual(result["choice"]["source"], "agent" if k < 4 else "local")
                self.assertEqual(await page.locator("input").evaluate_all("xs=>xs.findIndex(x=>x.checked)"),
                                 CASES[k][-1])
                await page.close()
        self.assertEqual(len(received), 4)
        self.assertEqual(checks, ["Preview"]*5)
        for w, h, prompt, magic in received:
            self.assertTrue(0 < w < 1280 and 0 < h < 720)
            self.assertIn(HIGHEST, prompt)
            self.assertNotIn("Item-", prompt)
            self.assertEqual(magic, b"\x89PNG\r\n\x1a\n")

    async def test_owner_veto_covers_local_route(self):
        async def policy(task, goal, mapping):
            return not goal["text"].startswith("Item-4-")

        async with self.session(approve=policy) as session:
            for i in range(5):
                await populate(self.page, i)
                result = await self.run_one(session)
            self.assertEqual(result["status"], "handoff")
            self.assertEqual(result["choice"]["source"], "local")
            self.assertTrue(result["choice"]["veto"])
            await self.untouched()
            await populate(self.page, 6)
            next_item = await self.run_one(session)
            self.assertEqual(next_item["choice"]["source"], "agent")
            self.assertEqual(next_item["choice"]["stage"], "frozen")


@unittest.skipUnless(async_playwright, "Python Playwright required")
class Example(unittest.IsolatedAsyncioTestCase):
    async def test_independent_pages_agree_with_direct_agent(self):
        direct, reuse = await practice(False), await practice(True)
        self.assertTrue(all(e["source"] == "agent" for e in direct["entries"]))
        self.assertEqual([e["actual"] for e in direct["entries"]], [e["actual"] for e in reuse["entries"]])
        self.assertEqual([e["source"] for e in reuse["entries"]], ["agent"]*4+["local", "agent", "local"])


if __name__ == "__main__":
    unittest.main()
