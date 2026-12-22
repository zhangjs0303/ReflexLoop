"""Offline regression of the opt-in ReflexLoop routine transaction."""
import asyncio
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_site_transfer as fixture
from reflexloop_routine import DraftRoutine
from restart_agent import replay

SUPPORTED = fixture.async_playwright and sys.platform in ("linux", "darwin")


@unittest.skipUnless(SUPPORTED, "local Chromium and POSIX vault required")
class RoutineCheckpoint(unittest.IsolatedAsyncioTestCase):
    session = fixture.SiteTransfer.session
    ticket = fixture.SiteTransfer.ticket

    async def asyncSetUp(self):
        await fixture.SiteTransfer.asyncSetUp(self)
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.config = dict(directory=temp.name, domain="queue-v1", retain_schema=True, retain_evidence=True)

    def owner_session(self, **changes):
        return self.session(routine_storage=self.config, **changes)

    async def visit(self, index, site=None, **changes):
        async with self.owner_session(**changes) as session:
            return await self.ticket(session, index, site)

    async def test_default_off_and_explicit_consent(self):
        for change in [dict(retain_evidence=False), dict(retain_schema=1),
                       dict(domain=""), dict(retention_ms=999), dict(directory="relative")]:
            with self.assertRaises(ValueError):
                self.session(routine_storage={**self.config, **change})
        with self.assertRaises(ValueError):
            self.owner_session(discover_pages=False)
        with self.assertRaises(ValueError):
            self.owner_session(storage=self.config)
        async with self.session() as runner:
            self.assertIsInstance(runner, DraftRoutine)
            r, _, _ = await self.ticket(runner, 0)
            self.assertNotIn("checkpoint", r)
        self.assertFalse(list(Path(self.config["directory"]).iterdir()))

    async def test_policy_and_owner_cannot_read_or_erase(self):
        self.assertTrue((await self.visit(0))[0]["checkpoint"]["committed"])
        for opts in [dict(scope="new"), dict(goal="other"), dict(authority=lambda:"another")]:
            r, _, events = await self.visit(1, **opts)
            self.assertEqual((r["reason"], events), ("draft-domain-mismatch", []))
        async with self.owner_session(scope="other") as runner:
            with self.assertRaises(ValueError):
                await runner.erase_memory()
        r, _, _ = await self.visit(1)
        self.assertEqual(r["order_examples"], 2, r)

    async def test_revocation_while_saving_does_not_publish(self):
        async with self.owner_session() as runner:
            transaction = runner._session._transaction
            replies = []

            async def revoke(op, **payload):
                reply = await transaction(op, **payload)
                replies.append(op)
                if op == "save":
                    self.owner = "other"
                return reply

            runner._session._transaction = revoke
            r, _, events = await self.ticket(runner, 0)
            self.assertEqual(replies, ["open", "save"])
            self.assertEqual(len(events), 7)
            self.assertEqual((r["status"], r["reason"], r["retired"]),
                             ("inspect", "authority-changed", True))
            self.assertFalse(r["checkpoint"]["committed"])
            self.assertIs(r["checkpoint"]["published"], False)
        self.owner = "owner"
        r, _, events = await self.visit(1)
        self.assertEqual((r["reason"], events), ("draft-memory-review", []))

    async def test_cancellation_after_prepare_drops_pending_without_publication(self):
        ready = asyncio.Event()
        async with self.owner_session() as runner:
            transaction = runner._session._transaction

            async def hold(op, **payload):
                reply = await transaction(op, **payload)
                if op == "save":
                    ready.set()
                    await asyncio.Event().wait()
                return reply

            runner._session._transaction = hold
            pending = Path(self.config["directory"], ".reflexloop-routine", "reflexloop.pending")
            job = asyncio.create_task(self.ticket(runner, 0))
            try:
                await asyncio.wait_for(ready.wait(), 15)
                self.assertTrue(pending.is_file())
                r, _, events = await self.visit(1)
                self.assertEqual((r["reason"], events), ("vault-busy", []))
            finally:
                job.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await job
        self.assertFalse(pending.exists())
        r, _, events = await self.visit(1)
        self.assertEqual((r["reason"], events), ("draft-memory-review", []))

    async def test_revocation_after_publication_reports_disk_state(self):
        async with self.owner_session() as runner:
            transaction = runner._session._transaction

            async def revoke(op, **payload):
                reply = await transaction(op, **payload)
                if op == "commit":
                    self.owner = "other"
                return reply

            runner._session._transaction = revoke
            r, _, _ = await self.ticket(runner, 0)
            self.assertEqual((r["status"], r["reason"], r["retired"]),
                             ("inspect", "authority-changed", True))
            self.assertFalse(r["checkpoint"]["committed"])
            self.assertIs(r["checkpoint"]["published"], True)
        r, _, events = await self.visit(1)
        self.assertEqual((r["reason"], events), ("draft-domain-mismatch", []))

    async def test_unacknowledged_commit_is_not_reported_as_done_or_rolled_back(self):
        async with self.owner_session() as runner:
            transaction = runner._session._transaction

            async def lose_reply(op, **payload):
                reply = await transaction(op, **payload)
                if op == "commit":
                    raise asyncio.TimeoutError
                return reply

            runner._session._transaction = lose_reply
            r, _, _ = await self.ticket(runner, 0)
            self.assertEqual((r["status"], r["reason"], r["retired"]), ("inspect", "deadline", True))
            self.assertFalse(r["checkpoint"]["committed"])
            self.assertIsNone(r["checkpoint"]["published"])

    async def test_review_denied_after_all_inputs_quarantines_until_explicit_reset(self):
        async def veto(*_):
            return False
        await self.visit(0)
        r, _, events = await self.visit(1, verify_complete=veto)
        self.assertEqual((r["status"], r["reason"], len(events)), ("inspect", "completion-denied", 7))
        self.assertFalse(r["checkpoint"]["committed"])
        self.calls.clear()
        r, _, events = await self.visit(1)
        self.assertEqual((r["reason"], events, self.calls), ("draft-memory-review", [], []))
        async with self.owner_session() as runner:
            await runner.erase_memory()
            r, _, _ = await self.ticket(runner, 2)
            self.assertEqual((r["order_examples"], r["checkpoint"]["resumed"]), (1, False))

    async def test_exclusive_during_review_and_cancellation(self):
        ready = asyncio.Event()
        async def hold(*_):
            ready.set()
            await asyncio.Event().wait()

        job = asyncio.create_task(self.visit(0, verify_complete=hold))
        try:
            await asyncio.wait_for(ready.wait(), 15)
            r, _, events = await self.visit(1)
            self.assertEqual((r["reason"], events), ("vault-busy", []))
        finally:
            job.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await job
        r, _, events = await self.visit(1)
        self.assertEqual((r["reason"], events), ("draft-memory-review", []))

    async def test_audit_counter_carries_over_refused_destination_and_process_exit(self):
        for i in range(4):
            r, _, _ = await self.visit(i)
            self.assertEqual(r["status"], "done", r)
        self.calls.clear()
        self.denied = True
        r, _, events = await self.visit(4, fixture.B)
        self.assertEqual((r["reason"], events), ("transfer-denied", []))
        self.denied = False
        for i in range(4):
            r, _, events = await self.visit(4+i%2, (fixture.B, fixture.C)[i%2])
            self.assertEqual((r["status"], len(events), r["checkpoint"]["local_uses"]), ("done",7,i+2), r)
        r, _, events = await self.visit(5, fixture.C)
        self.assertEqual((r["reason"], events, self.calls), ("transfer-not-ready", [], []))
        r, _, _ = await self.visit(0)
        self.assertEqual(r["order_source"], "planner", r)

    async def test_separate_workers_recheck_cached_field_against_new_rows(self):
        records = await asyncio.to_thread(replay)
        self.assertEqual(len(records), 7, records[-1])
        self.assertEqual([r["checkpoint"]["resumed"] for r in records], [False]+[True]*6)
        self.assertTrue(all(r["checkpoint"]["committed"] for r in records))
        self.assertEqual([len(r["teacher"]) for r in records], [4,4,4,3,0,0,0])
        self.assertEqual([len(r["questions"]) for r in records[4:]], [0,1,0])
        self.assertEqual([len(r["reviews"]) for r in records[4:]], [0,1,1])
        self.assertEqual([r["events"][1][2] for r in records[4:]], ["Route-5-4","Route-6-2","Route-7-3"])
        self.assertEqual(records[-1]["fields"]["remaining"], 0)
        self.assertTrue(records[-1]["fields"]["events"][0]["cached"])

    async def test_fresh_worker_without_history_does_not_act_on_same_last_ticket(self):
        from agreement_agent import practice
        trace = await practice(clarify=True, worker=6, routine_storage=self.config)
        r = trace["records"][0]
        self.assertEqual((r["reason"], r["events"], r["teacher"]), ("transfer-not-ready", [], []))
        self.assertFalse(trace["questions"])

    async def test_erase_in_another_worker_invalidates_open_session(self):
        async with self.owner_session() as first:
            for i in range(4):
                r, _, _ = await self.ticket(first, i)
                self.assertEqual(r["status"], "done")
            async with self.owner_session() as other:
                await other.erase_memory()
            r, _, events = await self.ticket(first, 4, fixture.B)
            self.assertEqual((r["reason"], events), ("transfer-not-ready", []))
            self.assertFalse(r["checkpoint"]["resumed"])

    async def test_paired_field_permission_rechecked_after_restart(self):
        mirror, _, _, _ = await fixture.open_ticket(self.ctx, 4, opaque=True)
        self.addAsyncCleanup(mirror.close)
        seen = []

        async def reference(src, dest, title):
            seen.append(title)
            await mirror.goto(src)
            return mirror

        async def columns(src, dest, title, pairs):
            self.assertIn(("评分", "Score"), pairs)
            return not self.denied

        opts = dict(reference_page=reference, permit_columns=columns, approve=fixture.yes,
                    permit_transfer=fixture.yes)
        async with self.owner_session(**opts) as session:
            await fixture.SiteTransfer.train(self, session)
            r, _, _ = await self.ticket(session, 4, fixture.B, "translated")
            self.assertEqual(r["status"], "done", r)
        self.denied = True
        async with self.owner_session(**opts) as session:
            r, _, events = await self.ticket(session, 5, fixture.B, "translated")
            self.assertEqual((r["reason"], events), ("columns-denied", [["page","Route"]]), r)
            self.assertEqual(seen, list(fixture.ORDER))
