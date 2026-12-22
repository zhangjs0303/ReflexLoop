"""Offline, headless Chromium. Both dsh entry points are replaced before import."""
import asyncio
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from reflexloop_draft import DeepSeekTarget
from reflexloop_routine import DraftRoutine
try:
    from playwright.async_api import async_playwright
except ModuleNotFoundError:
    async_playwright = None
if async_playwright:
    from journey_agent import allow, open_ticket, ROOT as ROUTE, STEPS, ORDER, fields

STUB = ROOT / "test" / "draft-harness-stub.cjs"
OFFLINE = "/nonexistent/offline-only-node"
GOAL = "Prepare a delivery preview. Compare the route before the carrier and choose packaging last."


def replies(reuse):
    # Only the CLI fixture receives scripted outputs. The independent assertions
    # below check actual browser events and all outbound images.
    labels = []
    for i in range(6):
        for title in ORDER:
            if not reuse or i < 3:
                labels.append(title)
            if not reuse or i < 4:
                candidates = [row for row in fields(i, title) if row[2]]
                pick = min if title == "Packaging" else max
                labels.append(pick(candidates, key=lambda r:r[1])[0])
    return labels


async def yes(*args):
    return True


@unittest.skipUnless(async_playwright and sys.platform in ("linux", "darwin"), "Playwright on POSIX")
class MenuTeacher(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.log = Path(directory.name) / "offline.jsonl"
        self.mode = "select"
        self.answers = replies(True)
        self.approved = []
        self.owner = "first"
        pw = await async_playwright().start()
        self.addAsyncCleanup(pw.stop)
        browser = await pw.chromium.launch(headless=True)
        self.addAsyncCleanup(browser.close)
        self.ctx = await browser.new_context(offline=True, service_workers="block")
        real = asyncio.create_subprocess_exec

        async def spawn(executable, port, **opts):
            self.assertEqual((executable, Path(port)), (OFFLINE, ROOT / "draft-port.cjs"))
            return await real("node", str(STUB), str(self.log), self.mode, json.dumps(self.answers), **opts)

        gate = patch.object(asyncio, "create_subprocess_exec", spawn)
        gate.start()
        self.addCleanup(gate.stop)

    async def approve_image(self, png, goal):
        self.approved.append((hashlib.sha256(png).hexdigest(), goal))
        return True

    def target(self, n=6, grant=None):
        return DeepSeekTarget(max_calls=n, authorize_upload=grant or self.approve_image, allow_upload=True)

    def runner(self, teacher, **changes):
        opts = dict(goal=GOAL, steps=STEPS, record_route=ROUTE, scope="offline-harness", node=OFFLINE,
                    authority=lambda:self.owner, reversible_draft=True, allow_screenshots=True,
                    discover_pages=True, navigate_from_image=True, deepseek=teacher,
                    permit_step=yes, approve=allow, verify_complete=yes, permit_navigation=yes)
        return DraftRoutine(**{**opts, **changes})

    async def run_ticket(self, session, i=0, reuse=True, **kwargs):
        page, key, req, events = await open_ticket(self.ctx, i, opaque=True)
        self.page = page
        try:
            result = await session.run(page, record_id=key, reuse=reuse, **kwargs)
            return result, req, events
        finally:
            await page.close()

    def logs(self, kind="request"):
        if not self.log.exists():
            return []
        return [d for d in map(json.loads, self.log.read_text().splitlines()) if d["type"]==kind]

    async def test_exact_crops_and_same_browser_actions_under_one_cap(self):
        traces = []
        images = []
        for reuse, cap in ((False,36),(True,21)):
            self.answers = replies(reuse)
            teacher = self.target(cap)
            self.approved.clear()
            batch = []
            async with self.runner(teacher) as agent:
                for i in range(6):
                    r, req, events = await self.run_ticket(agent, i, reuse)
                    self.assertEqual((r["status"],r["witnessed"]), ("done",list(ORDER)), r)
                    self.assertEqual((len(req), len(events)), (5,7))
                    self.assertEqual([e[1 if e[0]=="page" else 2] for e in events],
                                     replies(False)[i*6:i*6+6]+["Review quote"])
                    batch.append((req, events))
                    log = r["teacher"]
                    self.assertEqual([e["kind"] for e in log["events"]], ["link","row"]*3)
                    self.assertEqual(log["grants"], [6,6,6,3,0,0][i] if reuse else 6)
                    self.assertEqual(log["remaining"], teacher.remaining)
                    for e in log["events"]:
                        expected = not reuse or i < (3 if e["kind"]=="link" else 4)
                        self.assertEqual(e["authorized"], expected)
                        self.assertEqual(e["outcome"], "select" if expected else "unused")
                self.assertEqual((teacher.grants, teacher.remaining), (cap, 0))
            receipts = self.logs()[-cap:]
            self.assertEqual(len(self.approved), cap)
            self.assertEqual([x[0] for x in self.approved], [x["hash"] for x in receipts])
            for (_, goal), request in zip(self.approved, receipts, strict=True):
                self.assertFalse(Path(request["view"]).exists())
                self.assertIn(json.dumps(goal,ensure_ascii=False), request["prompt"])
                self.assertNotIn("console.test", request["prompt"])
                self.assertNotIn("7001", request["prompt"])
                self.assertNotIn("Route-1-", request["prompt"])
                self.assertIn("exact full text", request["prompt"])
            images.append(self.approved.copy())
            traces.append(batch)
        self.assertEqual(traces[0], traces[1])
        self.assertEqual(images[0][:18]+images[0][19:24:2], images[1])
        self.assertEqual((len(self.logs()),len(self.logs("profile"))), (57,57))

    async def test_partial_budget_stops_with_current_receipt_and_never_resets(self):
        teacher = self.target(2)
        async with self.runner(teacher) as agent:
            r, req, events = await self.run_ticket(agent)
            self.assertEqual((r["status"], r["reason"], r["completed"]), ("inspect","harness-budget",["Route"]))
            self.assertEqual((r["teacher"]["grants"],len(req),len(events)), (2,2,2))
        async with self.runner(teacher) as agent:
            r, req, events = await self.run_ticket(agent)
            self.assertEqual((r["reason"],r["teacher"]["grants"],len(req),events), ("harness-budget",0,1,[]))
        self.assertEqual((len(self.logs()), len(self.logs("profile"))), (2,2))

    async def test_non_boolean_denial_and_profile_failure_send_nothing(self):
        async def deny(*args):
            return 1
        for self.mode, reason in [("select","harness-denied"),("profile-error","harness-isolation")]:
            teacher = self.target(grant=deny)
            async with self.runner(teacher) as agent:
                r, req, events = await self.run_ticket(agent)
                self.assertEqual((r["reason"], teacher.grants, len(req), events), (reason,0,1,[]),r)
        self.assertFalse(self.logs())

    async def test_bad_answer_stop_and_invisible_label_cannot_navigate(self):
        self.answers = ["Unknown"]
        for self.mode, reason in [("bad","harness-answer"),("stop","agent-declined"),("select","invalid-order")]:
            async with self.runner(self.target()) as agent:
                r, req, events = await self.run_ticket(agent)
                self.assertEqual((r["reason"],r["teacher"]["grants"],len(req),events), (reason,1,1,[]), r)
        self.assertEqual(len(self.logs()),3)

    async def test_stale_during_grant_or_owner_revocation_never_upload(self):
        async def revoke(*args):
            if repaint:
                await self.page.evaluate("document.styleSheets[0].insertRule('nav a { color:red }')")
            else:
                self.owner = "second"
            return True
        for repaint in (True, False):
            teacher = self.target(grant=revoke)
            async with self.runner(teacher) as agent:
                r, req, events = await self.run_ticket(agent)
                self.assertEqual((r["retired"], teacher.grants,len(req),events), (True,0,1,[]))
                self.assertEqual(r["reason"], "draft-image-changed" if repaint else "authority-changed")
        self.assertFalse(self.logs())

    async def test_policy_still_checks_harness_answer(self):
        async def deny(*args):
            return False
        async with self.runner(self.target(), permit_navigation=deny) as agent:
            r, req, events = await self.run_ticket(agent)
            self.assertEqual((r["reason"],r["teacher"]["grants"],len(req),events), ("navigation-denied",1,1,[]))

    async def test_cancel_reaps_pending_request_and_never_refunds_grant(self):
        self.mode = "stall"
        teacher = self.target()
        async with self.runner(teacher) as agent:
            task = asyncio.create_task(self.run_ticket(agent))
            for _ in range(250):
                if self.logs() or task.done():
                    break
                await asyncio.sleep(.02)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
        request, = self.logs()
        self.assertFalse(Path(request["view"]).exists())
        self.assertEqual(teacher.grants,1)
        with self.assertRaises(ProcessLookupError):
            os.kill(request["pid"], 0)

    async def test_concurrent_sessions_cannot_both_take_the_final_grant(self):
        barrier = asyncio.Event()
        arrivals = []

        async def rendezvous(*args):
            arrivals.append(True)
            if len(arrivals) == 2:
                barrier.set()
            await asyncio.wait_for(barrier.wait(), 5)
            return True

        teacher = self.target(1, rendezvous)
        other = await self.ctx.browser.new_context(offline=True, service_workers="block")
        first = await open_ticket(self.ctx, 0, opaque=True)
        second = await open_ticket(other, 1, opaque=True)
        async with self.runner(teacher) as a, self.runner(teacher) as b:
            result = await asyncio.gather(a.run(first[0],record_id=first[1]),
                                          b.run(second[0],record_id=second[1]))
        self.assertEqual((len(arrivals),teacher.grants,len(self.logs())),(2,1,1))
        self.assertEqual(sorted(r["teacher"]["grants"] for r in result),[0,1])
        self.assertEqual(sorted(len(t[3]) for t in (first,second)), [0,1])
        winner, = [r for r in result if r["teacher"]["grants"]]
        self.assertEqual(winner["teacher"]["events"][-1],
                         dict(kind="row", authorized=False, outcome="budget"))
        self.assertEqual(winner["status"],"inspect")
        self.assertIn("harness-budget", [r["reason"] for r in result])

    async def test_row_repaint_during_consent_stops_before_the_second_upload(self):
        async def change_row(png, goal):
            if goal.startswith("Select the row"):
                await self.page.evaluate("document.styleSheets[0].insertRule('td { color:red }')")
            return True
        teacher = self.target(grant=change_row)
        async with self.runner(teacher) as runner:
            r, req, events = await self.run_ticket(runner)
            self.assertEqual((r["reason"], r["status"]), ("draft-image-changed", "inspect"), r)
            self.assertEqual((len(req),events), (2,[["page","Route"]]))
            self.assertEqual((len(self.logs()), teacher.grants), (1,1))
            self.assertEqual(r["teacher"]["events"][-1]["outcome"],"stale")

    async def test_two_other_sites_without_new_teacher_grants(self):
        from transfer_agent import alternate, B, C

        async def permission(source, destination, record):
            return source == ROUTE and destination in (B, C)

        teacher = self.target(21)
        async with self.runner(teacher, permit_transfer=permission) as agent:
            for i in range(4):
                r, _, _ = await self.run_ticket(agent, i)
                self.assertEqual(r["status"], "done", r)
            self.assertEqual((teacher.remaining,len(self.logs())),(0,21))
            for i, destination in enumerate([B, C], start=4):
                page, key, requests, events = await alternate(self.ctx, destination, i)
                try:
                    r = await agent.run(page, record_id=key, reuse=True, transfer_route=destination)
                    self.assertEqual((r["status"],r["witnessed"]),("done",list(ORDER)),r)
                    self.assertTrue(r["transfer"]["active"])
                    self.assertEqual(r["teacher"]["grants"],0)
                    self.assertEqual([e["outcome"] for e in r["teacher"]["events"]],["unused"]*6)
                    self.assertEqual((len(events),len(requests)),(7,5))
                    self.assertEqual([e[2] for e in events if e[0]=="select"],
                                     replies(False)[i*6+1:i*6+6:2])
                finally:
                    await page.close()
        self.assertEqual((len(self.approved),len(self.logs()),len(self.logs("profile"))),(21,21,21))

    async def exercise_field(self, *, mode="ok"):
        from transfer_agent import alternate, C
        from reflexloop_routine import FieldAdvisor

        self.answers = replies(True)+["Quote score"]
        sent, checked = [], []

        async def grant(png, prompt):
            if prompt.startswith("Choose the single header"):
                sent.append((png,prompt))
                if mode == "changed":
                    await self.page.locator("tbody td").first.evaluate("c=>c.textContent='14'")
                if mode == "deny":
                    return False
            return True

        async def confirm(url, caption, source, answer):
            checked.append((caption,source,answer))
            return url == self.page.url and source=="Score" and answer=="Quote score"

        teacher = self.target(21 if mode=="budget" else 22,grant)
        advisor = FieldAdvisor(propose="deepseek", verify=confirm, max_questions=1)
        async with self.runner(teacher,approve=yes,permit_transfer=yes,permit_permutations=yes,
                               field_advisor=advisor) as agent:
            for i in range(4):
                page,key,_,_=await open_ticket(self.ctx,i,"two-numbers",opaque=True)
                try:
                    r=await agent.run(page,record_id=key,reuse=True)
                    self.assertEqual(r["status"],"done",r)
                finally:
                    await page.close()
            self.assertEqual(len(self.logs()),21)
            for i in (5,6):
                page,key,_,events=await alternate(self.ctx,C,i,change="split" if i==5 else "two-numbers",named=True)
                self.page=page
                try:
                    result=await agent.run(page,record_id=key,reuse=True,transfer_route=C)
                    if mode!="ok":
                        self.assertEqual(events,[["page","Route"]])
                        self.assertEqual((teacher.grants,len(self.logs()),checked),(21,21,[]))
                        return result
                    self.assertEqual(result["status"],"done",result)
                    self.assertEqual(result["teacher"]["grants"],int(i==5))
                    self.assertEqual(events[1][2],"Route-6-2" if i==5 else "Route-7-3")
                    self.assertEqual(result["fields"]["events"][0]["cached"],i==6)
                finally:
                    await page.close()
        self.assertEqual((teacher.grants,len(self.logs()),len(sent),len(checked)),(22,22,1,2))
        png,prompt=sent[0]
        self.assertEqual(hashlib.sha256(png).hexdigest(),self.logs()[-1]["hash"])
        self.assertEqual((int.from_bytes(png[16:20],"big"),int.from_bytes(png[20:24],"big")),(800,120))
        self.assertIn('"Score"',prompt)
        self.assertFalse(any(x in prompt for x in ("7006","office.test","Route","29","28","31")))

    async def test_shared_budget_and_header_only_advice(self):
        await self.exercise_field()

    async def test_field_denial_spends_no_upload(self):
        self.assertEqual((await self.exercise_field(mode="deny"))["reason"],"harness-denied")

    async def test_field_approval_cannot_outlive_target(self):
        self.assertEqual((await self.exercise_field(mode="changed"))["reason"],"draft-workflow-changed")

    async def test_zero_budget_no_field_upload(self):
        self.assertEqual((await self.exercise_field(mode="budget"))["reason"],"harness-budget")
