"""Regression checks for owner-authorized, no-teacher transfer between sites."""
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
    from transfer_agent import B, C, ROOT, GOAL, ORDER, STEPS, allow, alternate, open_ticket, practice


async def yes(*args):
    return True


@unittest.skipUnless(async_playwright, "local Chromium required")
class SiteTransfer(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        pw = await async_playwright().start()
        self.addAsyncCleanup(pw.stop)
        browser = await pw.chromium.launch(headless=True)
        self.addAsyncCleanup(browser.close)
        self.ctx = await browser.new_context(offline=True, service_workers="block")
        self.calls = []
        self.permissions = []
        self.denied = False
        self.owner = "owner"

    def session(self, **changes):
        async def transfer(source, target, key):
            self.permissions.append((source, target, key))
            return not self.denied

        async def plan(goal, names):
            self.calls.append("plan")
            return ORDER

        async def select(task):
            self.calls.append("row")
            legal = [r for r in task["rows"] if r["values"]["Eligible"]]
            pick = min if "lowest" in task["instruction"] else max
            return pick(legal, key=lambda r:r["values"]["Score"])["text"]

        opts = dict(record_route=ROOT, discover_pages=True, goal=GOAL, steps=STEPS,
                    permit_transfer=transfer, permit_navigation=yes, permit_step=yes,
                    scope="transfer", authority=lambda:self.owner, verify_complete=yes,
                    plan=plan, decide=select, approve=allow, reversible_draft=True)
        return DraftRoutine(**{**opts, **changes})

    async def ticket(self, runner, i, template=None, change=None, **opts):
        page,key,requests,events = (await open_ticket(self.ctx,i,opaque=True) if template is None
                                    else await alternate(self.ctx,template,i,change=change))
        self.page = page
        try:
            params = dict(record_id=key, reuse=True, transfer_route=template)
            result = await runner.run(page, **{**params, **opts})
            return result, requests, events
        finally:
            await page.close()

    async def train(self, runner, n=4):
        for i in range(n):
            r,_,_ = await self.ticket(runner,i)
            self.assertEqual(r["status"], "done", r)
            self.assertEqual(r["transfer"]["ready"], i>=3)

    async def test_verified_clicks_transfer_to_two_unseen_sites(self):
        rows = (await practice())["records"]
        self.assertEqual([len(r["teacher"]) for r in rows], [6,6,6,3,0,0])
        for r,n,k in zip(rows[4:], (5,6), (4,2), strict=True):
            self.assertEqual((r["order_source"],r["witnessed"]), ("local",list(ORDER)))
            self.assertEqual(len(r["requests"]),5)
            self.assertEqual(len(r["events"]),7)
            self.assertEqual(r["events"][1:6:2], [["select",s,f"{s}-{n}-{k}",False] for s in ORDER])
            self.assertEqual([s["source"] for s in r["steps"]],["local"]*3)

    async def test_no_early_use_and_no_invented_permission(self):
        async with self.session() as runner:
            await self.train(runner,3)
            r,req,events = await self.ticket(runner,4,B)
            self.assertEqual((r["reason"],len(req),events,self.permissions),("transfer-not-ready",1,[],[]))
            self.assertEqual((await self.ticket(runner,3))[0]["status"],"done")
            self.denied=True
            r,req,events = await self.ticket(runner,4,B)
            self.assertEqual((r["reason"],len(req),events),("transfer-denied",1,[]))
            self.assertEqual(self.permissions,[(ROOT,B,"7005")])
            self.denied=False
            for bad in (dict(reuse=False),dict(transfer_route=ROOT),dict(transfer_route=B+"?q=x")):
                with self.assertRaises(ValueError):
                    await self.ticket(runner,4,B,**bad)
            r,req,events = await self.ticket(runner,4,B,transfer_route=C)
            self.assertEqual((r["reason"],len(req),events),("draft-record-mismatch",1,[]))
            self.assertEqual(len(self.permissions),1)
            self.assertEqual((await self.ticket(runner,4,B))[0]["status"],"done")

    async def test_site_bindings_independent_and_rechecks_shared(self):
        async with self.session() as runner:
            await self.train(runner)
            before=self.calls.copy()
            for i,site in enumerate((B,C,None,B)):
                r,req,events=await self.ticket(runner,4+i%2,site)
                self.assertEqual((r["status"],len(events)),("done",7),r)
                self.assertEqual(self.calls,before)
            r,req,events=await self.ticket(runner,5,C)
            self.assertEqual((r["reason"],len(req),events),("transfer-not-ready",1,[]))
            self.assertEqual(self.calls,before)

    async def test_changed_target_never_overwrites_the_source(self):
        async with self.session() as runner:
            await self.train(runner)
            before=self.calls.copy()
            self.assertEqual((await self.ticket(runner,4,B))[0]["status"],"done")
            r,req,events=await self.ticket(runner,5,B,"moved")
            self.assertEqual((r["reason"],len(req),events),("draft-binding-changed",1,[]))
            self.assertEqual((await self.ticket(runner,5))[0]["status"],"done")
            self.assertEqual(self.calls,before)

    async def test_unknown_schema_and_tie_stop_before_row_without_teacher(self):
        for fault,reason in (("schema","workflow-columns-changed"),("tie","draft-transfer-unresolved")):
            async with self.session() as runner:
                await self.train(runner)
                before=self.calls.copy()
                r,req,events=await self.ticket(runner,4,B,fault)
                self.assertEqual((r["status"],r["reason"],r["retired"]),("inspect",reason,True),r)
                self.assertEqual((len(req),events,self.calls),(2,[["page","Route"]],before))

    async def test_target_policy_sees_current_url_and_can_veto(self):
        seen=[]
        async def approve(task, goal, mapping):
            if "transferURL" not in mapping:
                return True
            seen.append(mapping["transferURL"])
            return False
        async with self.session(approve=approve) as runner:
            await self.train(runner)
            before=self.calls.copy()
            r,req,events=await self.ticket(runner,4,C)
            self.assertEqual((r["status"],events,self.calls),("inspect",[["page","Route"]],before))
            self.assertEqual(seen,[req[-1]])

    async def test_no_implicit_transfer_by_opening_a_matching_site(self):
        async with self.session(permit_transfer=None) as runner:
            with self.assertRaises(ValueError):
                await self.ticket(runner,4,C)
            r,req,events=await self.ticket(runner,4,C,transfer_route=None)
            self.assertEqual((r["reason"],len(req),events),("draft-record-mismatch",1,[]))
            self.assertFalse(self.calls)

    async def test_bilingual_example_never_reopens_source_for_second_ticket(self):
        records = (await practice(renamed=True))["records"]
        first,second = records[4:]
        self.assertEqual(first["columns"],dict(compared=3,reused=0))
        self.assertEqual(first["reference"]["actions"],[])
        self.assertEqual(len(first["reference"]["requests"]),4)
        self.assertNotIn("reference",second)
        self.assertEqual(second["columns"],dict(compared=0,reused=3))
        for r,n,k in ((first,5,4),(second,6,2)):
            self.assertEqual(r["teacher"],[])
            self.assertEqual(r["events"][1:6:2], [["select",s,f"{s}-{n}-{k}",False] for s in ORDER])

    async def test_no_partial_opt_in(self):
        for bad in (dict(reference_page=yes),dict(permit_columns=yes),
                    dict(reference_page=yes,permit_columns=yes,permit_transfer=None)):
            with self.assertRaises(ValueError):
                self.session(**bad)

    async def test_no_action_on_wrong_reference_veto_or_changed_table(self):
        for fault,reason in (("wrong","reference-unavailable"),("value","reference-mismatch"),
                             ("deny","columns-denied"),("changed","reference-changed"),
                             ("target","draft-workflow-changed")):
            with self.subTest(fault=fault):
                mirror,_,_,inputs = await open_ticket(self.ctx,4,opaque=True)
                self.addAsyncCleanup(mirror.close)
                async def reference(src,dest,title):
                    if fault != "wrong":
                        await mirror.goto(src)
                    if fault == "value":
                        await mirror.locator("tbody td").nth(1).evaluate("el=>el.textContent='90'")
                    return mirror

                async def veto(src,dest,title,pairs):
                    self.assertIn(("Cost","Score"),pairs)
                    if fault == "changed":
                        await mirror.locator("tbody td").nth(1).evaluate("el=>el.textContent='91'")
                    if fault == "target":
                        await self.page.locator("tbody td").nth(3).evaluate("el=>el.textContent='91'")
                    return fault != "deny"

                async with self.session(reference_page=reference,permit_columns=veto) as runner:
                    await self.train(runner)
                    before=self.calls.copy()
                    r,req,events=await self.ticket(runner,4,B,"schema")
                    self.assertEqual((r["status"],r["reason"],r["retired"]),("inspect",reason,True),r)
                    self.assertEqual((inputs,events,self.calls),([],[["page","Route"]],before))
                    self.assertFalse(runner._targets)

    async def test_policy_sees_real_columns_and_further_header_change_stops(self):
        mirror,_,_,inputs=await open_ticket(self.ctx,4,opaque=True)
        self.addAsyncCleanup(mirror.close)
        reads,seen=[],[]
        async def reference(src,dest,title):
            reads.append(title)
            await mirror.goto(src)
            return mirror
        async def policy(task,goal,mapping):
            if "transferURL" not in mapping:
                return True
            seen.append(mapping["transferURL"])
            return (mapping["transferURL"]==self.page.url and mapping["checkColumn"]=="预览"
                    and ["评分","Score"] in mapping["sourceColumns"]
                    and all(set(r["values"])=={"评分","可选"} for r in task["rows"]))
        async with self.session(reference_page=reference,permit_columns=yes,approve=policy) as runner:
            await self.train(runner)
            before=self.calls.copy()
            r,_,_=await self.ticket(runner,4,B,"translated")
            self.assertEqual((r["status"],inputs,len(seen)),("done",[],3),r)
            self.assertNotIn("Route-5-",repr(runner._targets))
            r,_,events=await self.ticket(runner,5,B)
            self.assertEqual((r["reason"],events),("draft-binding-changed",[["page","Route"]]))
            self.assertEqual((reads,self.calls), (list(ORDER),before))
