"""Offline checklist tests. No external application or model credentials."""
import asyncio
from pathlib import Path
import shutil
import sys
import tempfile
import time
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from reflexloop_checklist import Checklist, View, _predict
from reflexloop_fragments import FragmentMemory
from reflexloop_routine import DraftRoutine
import test_site_transfer as fixture


async def yes(*args):
    return True


class Surface:
    def __init__(self):
        self.rev, self.done, self.active, self.clicks = 0, [], None, []
        self.clear = True
        self.corrupt = None

    async def read(self):
        view = dict(record="new",revision=self.rev,clear=self.clear,
                    available=[s for s in "BA" if s not in dict(self.done)],
                    active=self.active,done=list(self.done),columns=[],rows=[])
        if self.active:
            view.update(columns=["Enabled","Value"],
                        rows=[["High","false","10"],["Mid","true","7"],["Low","true","2"]])
        if self.corrupt:
            self.corrupt(view)
        return view

    async def press(self, revision, kind, name, deadline):
        if revision!=self.rev or deadline<=time.monotonic_ns():
            return False
        self.rev += 1
        self.clicks.append((kind,name))
        if kind=="open":
            self.active = name
        else:
            self.done.append([self.active,name])
            self.active = None
        return True


class ChecklistTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.owner = "owner"
        self.host = Surface()
        self.calls = []
        self.mem = FragmentMemory("AB")
        for i in range(3):
            self.mem.commit("AB",[False]*2,{k:bytes([i])*32 for k in "AB"})
        self.rules = {k:([dict(column="Enabled",kind="flag"),dict(column="Value",kind="number")],
                         dict(op=op,key="Value",where=dict(key="Enabled",value=True)))
                      for k,op in zip("AB",("max","min"))}
        self.agent = Checklist(self.mem,self.rules,5,lambda:self.owner,"owner","draft",
                               dict(A=("first",True),B=("second",True)))

    async def visit(self, **opts):
        async def choose(view):
            self.calls.append(view.available)
            return view.available[-1]
        return await self.agent.run(self.host, **{**dict(record="new", authorize=yes, permit=yes,
                                      verify=yes, choose_section=choose), **opts})

    async def test_owner_approval_before_read_and_every_step(self):
        async def no(*_):
            return False
        r = await self.visit(authorize=no)
        self.assertEqual((r["reason"],self.agent.remaining,self.host.clicks),("authority-denied",5,[]))
        r = await self.visit(permit=no)
        self.assertEqual((r["reason"],self.host.clicks),("denied",[]))

    async def test_expired_or_changed_view_cannot_press(self):
        async def refresh(*_):
            self.host.rev += 1
            return True
        r = await self.visit(permit=refresh)
        self.assertEqual((r["reason"],self.host.clicks),("view-changed",[]))
        async def wait(*_):
            await asyncio.sleep(1)
        r = await self.visit(permit=wait,within_ms=25)
        self.assertEqual((r["reason"],self.host.clicks),("deadline",[]))

    async def test_row_and_link_caps_are_independent_and_cannot_retrain(self):
        for _ in range(4):
            self.mem.commit("AB",[True,True],dict(A=b"x"*32,B=b"y"*32))
        snapshot = self.mem.export()
        for i in range(5):
            self.host = Surface()
            r = await self.visit()
            self.assertEqual((r["status"],self.host.done),("done",[["A","Mid"],["B","Low"]]))
            self.assertEqual(len(self.calls),i*2)
        self.assertEqual(self.mem.export(),snapshot)
        self.host = Surface()
        r = await self.visit()
        self.assertEqual((r["reason"],self.host.clicks),("source-audit-due",[]))

    async def test_single_effect_failure_retires_before_next_input(self):
        def wrong(v):
            if v["done"]:
                v["done"]=[["A","Low"]]
        self.host.corrupt = wrong
        r = await self.visit()
        self.assertEqual((r["status"],r["reason"],len(self.host.clicks)),("inspect","wrong-receipt",2))
        with self.assertRaises(ValueError):
            await self.visit()

    async def test_record_schema_and_ambiguous_names(self):
        for key, value in (("record","old"),("available",["A","Ａ"]),("clear",False)):
            self.host.corrupt = lambda v:v.update({key:value})
            r = await self.visit()
            self.assertEqual((r["status"],self.host.clicks),("handoff",[]))
        self.host.corrupt = lambda v:v.update(columns=["Value","Enabled"]) if v["active"] else None
        r = await self.visit()
        self.assertEqual((r["reason"],self.host.clicks),("schema-changed",[("open","A")]))

    async def test_interrupted_before_activation(self):
        async def interrupt(view,kind,title):
            if kind=="pick":
                self.host.clear = False
            return True
        r = await self.visit(permit=interrupt)
        self.assertEqual((r["status"],r["reason"],self.host.clicks),("inspect","interrupted",[("open","A")]))

    async def test_revocation_during_approval(self):
        async def revoke(*_):
            self.owner = "other"
            return True
        r = await self.visit(permit=revoke)
        self.assertEqual((r["reason"],self.host.clicks,r["retired"]),("authority-changed",[],True))

    async def test_date_and_only_select_unique_eligible_row(self):
        v=View(1,"new",("A",),(),"A",("Day","Yes"),
               (("left","2027-10-01","true"),("right","2026-12-03","false")))
        fields=[dict(column="Day",kind="date"),dict(column="Yes",kind="flag")]
        self.assertEqual(_predict(v,fields,dict(op="min",key="Day")),"right")
        self.assertEqual(_predict(v,fields,dict(op="only",where=dict(key="Yes",value=True))),"left")

    async def test_cancel_uncertain_input_and_reject_concurrent_visit(self):
        event=asyncio.Event()
        async def pause(*_):
            event.set()
            await asyncio.Event().wait()
        self.host.press=pause
        task=asyncio.create_task(self.visit())
        await asyncio.wait_for(event.wait(),2)
        with self.assertRaises(ValueError):
            await self.visit()
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task
        self.assertEqual(self.agent.remaining,0)


@unittest.skipUnless(fixture.async_playwright,"local Chromium required")
class HandoffTests(unittest.IsolatedAsyncioTestCase):
    async def test_partial_training_and_duplicate_take_blocked(self):
        await fixture.SiteTransfer.asyncSetUp(self)
        async def choose(goal,done,available):
            return fixture.ORDER[len(done)]
        async with fixture.SiteTransfer.session(self,plan=None,next_step=choose,learn_fragments=True) as runner:
            self.assertIsInstance(runner,DraftRoutine)
            for i in range(3):
                await fixture.SiteTransfer.ticket(self,runner,i)
            with self.assertRaises(ValueError):
                await runner.take_checklist()
            for i in range(3,5):
                await fixture.SiteTransfer.ticket(self,runner,i)
            other = await runner.take_checklist()
            self.assertEqual(other.remaining,4)
            with self.assertRaises(ValueError):
                await runner.take_checklist()
            with self.assertRaises(ValueError):
                await fixture.SiteTransfer.ticket(self,runner,5)

    @unittest.skipUnless(sys.platform=="darwin" and shutil.which("swiftc"),"local macOS AppKit required")
    async def test_browser_closed_before_two_appkit_tickets(self):
        from checklist_agent import practice
        d=await practice()
        self.assertEqual(len(d["source"]),4)
        first,second=d["desktop"]
        self.assertEqual(first["final"]["done"][2],["Route","Route 5.3"])
        self.assertEqual(second["final"]["done"][2],["Route","Route 6.4"])
        for r in d["desktop"]:
            self.assertEqual((r["status"],len(r["teacher"]),len(r["events"])),("done",4,14))
            self.assertTrue(all(e["confirmed"] for e in r["events"]))

    @unittest.skipUnless(sys.platform=="darwin" and shutil.which("swiftc"),"local macOS AppKit required")
    async def test_native_host_rejects_old_version_deadline_and_interruption(self):
        from checklist_agent import Preview, draft
        with tempfile.TemporaryDirectory() as folder:
            exe = Path(folder)/"preview"
            src = Path(__file__).resolve().parents[1]/"macos"/"ChecklistPreview.swift"
            proc = await asyncio.create_subprocess_exec("/usr/bin/swiftc","-parse-as-library",str(src),"-o",str(exe))
            self.assertEqual(await proc.wait(),0)
            proc = await asyncio.create_subprocess_exec(str(exe),stdin=asyncio.subprocess.PIPE,
                                                        stdout=asyncio.subprocess.PIPE)
            try:
                host = Preview(proc)
                await host.request("load",sections=draft(4),record="a")
                view = await host.read()
                rev = view["revision"]
                future = time.monotonic_ns()+10**10
                self.assertFalse(await host.press(rev,"open","Route",time.monotonic_ns()-1))
                self.assertFalse(await host.press(rev,"pick","Route",future))
                self.assertFalse(await host.press(rev,"open","Unknown",future))
                self.assertEqual(view,await host.read())
                await host.request("load",sections=draft(4),record="a")
                self.assertFalse(await host.press(rev,"open","Route",future))
                self.assertTrue(await host.press(rev+1,"open","Route",future))
                await host.request("interrupt")
                current = await host.read()
                self.assertFalse(current["clear"])
                self.assertFalse(await host.press(current["revision"],"pick",current["rows"][0][0],future))
                self.assertEqual(current,await host.read())
            finally:
                proc.stdin.close()
                await asyncio.wait_for(proc.wait(),5)
