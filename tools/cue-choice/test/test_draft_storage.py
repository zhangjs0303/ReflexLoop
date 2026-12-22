"""Local persistent Python integration tests. No credentials or model calls."""
import asyncio
import sys
import tempfile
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
    from draft_practice import CASES, TITLE, choose, populate, restart, allow

SUPPORTED = async_playwright is not None and sys.platform in ("darwin", "linux")


@unittest.skipUnless(SUPPORTED, "requires Python Playwright on macOS or Linux")
class StoredDraft(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.config = {"directory": temp.name, "domain": "synthetic-v1", "retain_evidence": True}
        self.storage = Path(temp.name) / ".reflexloop-draft"
        self.pw = await async_playwright().start()
        self.addAsyncCleanup(self.pw.stop)
        self.browser = await self.pw.chromium.launch(headless=True)
        self.addAsyncCleanup(self.browser.close)
        self.page = await self.browser.new_page(offline=True)
        self.owner = "local-one"

    def session(self, **kwargs):
        config = dict(scope="queue-v1", authority=lambda: self.owner, reversible_draft=True,
                      approve=allow, decide=choose, storage=self.config)
        return DraftSession(**{**config, **kwargs})

    async def run_one(self, index, session, page=None):
        page = page or self.page
        await populate(page, index)
        return await session.run(page, instruction=CASES[index][2], caption=TITLE,
                                 on=True, reuse_choice=True)

    async def visit(self, index, **kwargs):
        async with self.session(**kwargs) as session:
            return await self.run_one(index, session)

    async def test_explicit_consent_and_no_default_files(self):
        for extra in [{"directory": "../drafts"}, {"domain": ""}, {"retention_ms": True},
                      {"retain_evidence": False}, {"path": "unknown"}]:
            with self.assertRaises(ValueError):
                self.session(storage={**self.config, **extra})
        r = await self.visit(0, storage=None)
        self.assertEqual(r["status"], "changed")
        self.assertNotIn("storage", r)
        self.assertFalse(self.storage.exists())

    async def test_image_teacher_gets_only_crops_until_resumed_local_choice(self):
        images = []
        approvals = []

        async def read(png, goal):
            i = len(images)
            images.append((png[:8], goal))
            return {"op": "select", "text": f"Item-{i}-{CASES[i][-1]}"}

        async def check(*args):
            approvals.append(args[1]["text"])
            return await allow(*args)

        for i in range(5):
            r = await self.visit(i, decide=None, allow_screenshots=True,
                                 decide_from_image=read, approve=check)
            self.assertEqual(r["status"], "changed", r)
            self.assertEqual(r["visual"]["captures"], 0 if i == 4 else 2)
            self.assertEqual(r["choice"]["source"], "local" if i == 4 else "agent")
        self.assertEqual(len(images), 4)
        self.assertEqual(len(approvals), 5)
        for magic, goal in images:
            self.assertEqual(magic, b"\x89PNG\r\n\x1a\n")
            self.assertNotIn("Item-", goal)
        self.assertEqual((await self.visit(4))["memory"], "new")

    async def test_audit_budget_survives_restart_and_veto(self):
        for i in range(4):
            self.assertEqual((await self.visit(i))["choice"]["source"], "agent")
        for j in range(5):
            r = await self.visit(4)
            self.assertEqual(r["choice"]["source"], "local")
            self.assertEqual(r["choice"]["localSinceAudit"], j+1)
        self.assertEqual((await self.visit(4))["choice"]["source"], "agent")

        async def deny(*args):
            return False

        veto = await self.visit(4, approve=deny)
        self.assertTrue(veto["choice"]["veto"])
        self.assertEqual(veto["status"], "handoff")
        later = await self.visit(4)
        self.assertEqual(later["choice"]["stage"], "frozen")
        self.assertEqual(later["choice"]["source"], "agent")

    async def test_identity_and_policy_mismatch_never_use_old_choices(self):
        await self.visit(0)
        self.assertEqual((self.storage / "reflexloop.sealed").stat().st_mode & 0o777, 0o600)
        attempts = []

        async def teacher(task):
            attempts.append(task)
            return await choose(task)

        self.owner = "different-account"
        other = await self.visit(1, decide=teacher)
        self.assertEqual(other["reason"], "draft-domain-mismatch")
        self.owner = "local-one"
        changed = await self.visit(1, storage={**self.config, "domain": "new-policy"}, decide=teacher)
        self.assertEqual(changed["reason"], "draft-domain-mismatch")
        self.assertEqual(attempts, [])
        self.assertEqual((await self.visit(1))["choice"]["verified"], 2)
        different_scope = await self.visit(2, scope="other-workflow")
        self.assertEqual(different_scope["memory"], "new")

    async def test_dropped_approval_leaves_review_record_and_no_stale_lock(self):
        entered = asyncio.Event()

        async def wait_for_owner(*args):
            entered.set()
            await asyncio.Event().wait()

        async with self.session(approve=wait_for_owner) as session:
            call = asyncio.create_task(self.run_one(0, session))
            await asyncio.wait_for(entered.wait(), 5)
            call.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await call
        self.assertEqual(await self.page.locator("input:checked").count(), 0)
        self.assertFalse((self.storage / "reflexloop.lock").exists())
        result = await self.visit(0)
        self.assertEqual(result["reason"], "draft-memory-review", result)
        self.assertEqual(result["status"], "inspect")
        self.assertFalse(result["dispatched"])
        async with self.session() as owner:
            await owner.erase_memory()
        self.assertFalse(list(self.storage.iterdir()))
        self.assertEqual((await self.visit(0))["memory"], "new")

    async def test_simultaneous_workers_cannot_use_same_record(self):
        entered, release = asyncio.Event(), asyncio.Event()

        async def teacher(task):
            entered.set()
            await release.wait()
            return await choose(task)

        second = await self.browser.new_page(offline=True)
        async with self.session(decide=teacher) as leader, self.session() as follower:
            call = asyncio.create_task(self.run_one(0, leader))
            await asyncio.wait_for(entered.wait(), 4)
            try:
                other = await self.run_one(1, follower, second)
                self.assertEqual(other["reason"], "vault-busy")
                self.assertFalse(other["dispatched"])
            finally:
                release.set()
            self.assertEqual((await call)["status"], "changed")
            self.assertEqual((await self.run_one(1, follower, second))["choice"]["verified"], 2)

    async def test_failed_effect_cannot_resume_before_review(self):
        # set_content replaces the document. Arm this on the final page.
        async def prevent(*_):
            await self.page.evaluate("""() => {
                window.attempts = 0;
                document.addEventListener('click', e => {
                    window.attempts++;
                    e.preventDefault();
                }, {once:true});
            }""")
            return True

        first = await self.visit(0, approve=prevent)
        self.assertEqual(await self.page.evaluate("window.attempts"), 1)
        self.assertEqual(await self.page.locator("input:checked").count(), 0)
        self.assertEqual(first["status"], "inspect")
        self.assertEqual(first["storage"], {"saved": 0, "blocked": True})
        next_request = await self.visit(1)
        self.assertEqual(next_request["reason"], "draft-memory-review")
        self.assertFalse(next_request["dispatched"])

    async def test_unacknowledged_effect_never_reappears_as_evidence(self):
        async with self.session() as session:
            receive = session._receive

            async def drop_commit():
                message = await receive()
                if message.get("kind") == "commit":
                    self.owner = "revoked"
                return message

            session._receive = drop_commit
            first = await self.run_one(0, session)
        self.assertEqual(first["status"], "inspect")
        self.assertEqual(await self.page.locator("input:checked").count(), 1)
        self.owner = "local-one"
        blocked = await self.visit(1)
        self.assertEqual(blocked["reason"], "draft-memory-review")
        self.assertFalse(blocked["dispatched"])


@unittest.skipUnless(SUPPORTED, "requires Python Playwright on macOS or Linux")
class Processes(unittest.TestCase):
    def test_seven_real_python_workers(self):
        result = restart()
        entries = result["entries"]
        self.assertEqual(len({e["worker"] for e in entries}), 7)
        self.assertEqual([e["source"] for e in entries], ["agent"]*4+["local", "agent", "local"])
        self.assertEqual([e["storage"]["saved"] for e in entries], [1]*5+[2]*2)


if __name__ == "__main__":
    unittest.main()
