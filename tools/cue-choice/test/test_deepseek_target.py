"""Offline CLI contract tests. Never launch a provider or access an account."""
import asyncio
import hashlib
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from reflexloop_draft import DraftSession, DeepSeekTarget, check_deepseek
try:
    from playwright.async_api import async_playwright
except ModuleNotFoundError:
    async_playwright = None
if async_playwright:
    from draft_practice import CASES, TITLE, allow, populate

STUB = ROOT / "test" / "draft-harness-stub.cjs"
SENTINEL = "/nonexistent/offline-only-node"


@unittest.skipUnless(async_playwright and sys.platform in ("darwin", "linux"), "Playwright on POSIX")
class Teacher(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.log = Path(directory.name) / "calls.jsonl"
        self.mode = "select"
        self.images = []
        self.pw = await async_playwright().start()
        self.addAsyncCleanup(self.pw.stop)
        self.browser = await self.pw.chromium.launch(headless=True)
        self.addAsyncCleanup(self.browser.close)
        self.page = await self.browser.new_page(offline=True)
        self.account = "offline-test"
        real = asyncio.create_subprocess_exec

        async def spawn(executable, port, **kwargs):
            self.assertEqual(executable, SENTINEL)
            self.assertEqual(Path(port), ROOT / "draft-port.cjs")
            return await real("node", str(STUB), str(self.log), self.mode, **kwargs)

        patched = patch.object(asyncio, "create_subprocess_exec", spawn)
        patched.start()
        self.addCleanup(patched.stop)

    async def accept(self, png, goal):
        self.images.append((hashlib.sha256(png).hexdigest(), goal))
        return True

    def target(self, limit=5, callback=None):
        return DeepSeekTarget(max_calls=limit, authorize_upload=callback or self.accept, allow_upload=True)

    def session(self, target, **opts):
        options = dict(scope="demo", authority=lambda: self.account, approve=allow, deepseek=target,
                       reversible_draft=True, allow_screenshots=True, node=SENTINEL)
        return DraftSession(**{**options, **opts})

    async def step(self, session, i, **opts):
        await populate(self.page, i)
        return await session.run(self.page, instruction=CASES[i][2], caption=TITLE,
                                 reuse_choice=True, on=True, **opts)

    def logs(self, kind):
        if not self.log.exists():
            return []
        return [d for d in map(json.loads, self.log.read_text().splitlines()) if d["type"] == kind]

    async def test_check_profile_only(self):
        self.assertEqual((await check_deepseek(node=SENTINEL))["version"], "0.0.0-test")
        self.assertEqual(len(self.logs("profile")), 1)
        self.assertFalse(self.logs("request"))

    async def test_explicit_upload_consent_and_call_limits(self):
        for limit in [0, -1, 1.5, True, None]:
            with self.assertRaises(ValueError):
                self.target(limit)
        with self.assertRaises(ValueError):
            DeepSeekTarget(max_calls=3, authorize_upload=self.accept)
        for opts in ({"allow_screenshots": False}, {"decide": allow}, {"decide_from_image": self.accept}):
            with self.assertRaises(ValueError):
                self.session(self.target(), **opts)
        self.assertFalse(self.log.exists())

    async def test_exact_received_bytes_and_local_bypass_after_grant_budget(self):
        target = self.target()
        async with self.session(target) as session:
            for i, (*_, winner) in enumerate(CASES):
                r = await self.step(session, i)
                self.assertEqual(r["status"], "changed", r)
                local = i in (4, 6)
                self.assertEqual(r["visual"]["captures"], 0 if local else 2)
                self.assertEqual(r["upload"]["authorized"], not local)
                self.assertEqual(r["harness"]["outcome"], "unused" if local else "select")
                self.assertEqual(await self.page.locator("input").evaluate_all("xs=>xs.findIndex(x=>x.checked)"),
                                 winner)
        self.assertEqual((target.grants, target.remaining), (5, 0))
        requests = self.logs("request")
        self.assertEqual(len(requests), 5)
        self.assertEqual(len(self.logs("profile")), 5)
        self.assertEqual(len(self.images), 5)
        for (digest, goal), request in zip(self.images, requests):
            self.assertEqual(request["hash"], digest)
            self.assertFalse(Path(request["view"]).exists())
            self.assertNotIn("Item-", request["prompt"])
            self.assertNotIn("pixel answer", goal)
            self.assertIn("exact full text", request["prompt"])
        async with self.session(target) as fresh:
            r = await self.step(fresh, 0)
            self.assertEqual(r["harness"]["outcome"], "budget")
            self.assertEqual(r["visual"]["captures"], 0)
            self.assertEqual(r["visual"]["calls"], 0)
            self.assertFalse(r["dispatched"])
        self.assertEqual(len(self.logs("profile")), 5)

    async def test_bool_denial_and_failed_profile_never_reach_model(self):
        async def deny(*args):
            return 1

        target = self.target(callback=deny)
        async with self.session(target) as session:
            r = await self.step(session, 0)
            self.assertEqual(r["harness"]["outcome"], "denied", r)
            self.assertFalse(r["dispatched"])
        self.assertEqual(target.grants, 0)
        self.mode = "profile-error"
        async with self.session(self.target()) as session:
            r = await self.step(session, 0)
            self.assertEqual(r["reason"], "harness-isolation")
        self.assertFalse(self.images)
        self.assertFalse(self.logs("request"))

    async def test_bad_answer_and_refusal_consume_budget_without_action(self):
        target = self.target(2)
        for mode in ("bad", "stop"):
            self.mode = mode
            async with self.session(target) as session:
                r = await self.step(session, 0)
                self.assertFalse(r["dispatched"], r)
                self.assertEqual(r["status"], "handoff")
                if mode == "bad":
                    self.assertEqual(r["reason"], "harness-answer")
        self.assertEqual(target.remaining, 0)
        self.assertEqual(len(self.logs("request")), 2)

    async def test_owner_revocation_before_upload(self):
        async def revoke(png, goal):
            self.account = "revoked"
            return True
        target = self.target(callback=revoke)
        async with self.session(target) as session:
            r = await self.step(session, 0)
            self.assertFalse(r["dispatched"])
        self.assertFalse(self.logs("request"))
        self.assertEqual(target.grants, 0)

    async def test_local_veto_after_upload(self):
        async def veto(*args):
            return False
        async with self.session(self.target(), approve=veto) as session:
            r = await self.step(session, 0)
            self.assertTrue(r["choice"]["veto"])
            self.assertFalse(r["dispatched"])
        self.assertEqual(len(self.logs("request")), 1)

    async def test_cancel_reaps_detached_cli_and_cleans_local_crop(self):
        self.mode = "stall"
        target = self.target()
        async with self.session(target) as session:
            task = asyncio.create_task(self.step(session, 0))
            for _ in range(200):
                if self.logs("request") or task.done():
                    break
                await asyncio.sleep(.02)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
        request, = self.logs("request")
        self.assertFalse(Path(request["view"]).exists())
        with self.assertRaises(ProcessLookupError):
            os.kill(request["pid"], 0)
        self.assertEqual(await self.page.locator("input:checked").count(), 0)
        self.assertEqual(target.grants, 1)


if __name__ == "__main__":
    unittest.main()
