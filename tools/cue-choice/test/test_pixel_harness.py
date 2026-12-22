"""Exercise the pixel decision port with both dsh entry points replaced before import."""
import asyncio
import base64
import hashlib
import json
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT),str(ROOT/"test")]
from reflexloop_draft import DeepSeekTarget
from reflexloop_checklist import Checklist
from reflexloop_fragments import FragmentMemory
from test_pixel_checklist import Image, synthetic, async_playwright
if Image:
    from reflexloop_pixels import PixelChecklist, VisionWorker
    from reflexloop_pixel_harness import run_pixels

OFFLINE = "/nonexistent/reflexloop-pixel-test-only"
STUB = ROOT / "test" / "draft-harness-stub.cjs"
STEPS = {"Alpha":("Select the top eligible rank",True),"Beta":("Select the bottom eligible rank",True)}


async def yes(*_):
    return True


@unittest.skipUnless(Image and sys.platform in ("linux","darwin"), "Pillow and POSIX")
class PixelHarness(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.log = self.tmp/"stub.jsonl"
        self.mode, self.answers = "select", ["Alpha","Blue"]
        self.granted, self.taps = [], []
        self.rev, self.owner = 1, "test"
        self.png,self.words = synthetic()
        self.target = self.budget(4)
        original = asyncio.create_subprocess_exec

        async def substitute(exe,*args,**kw):
            if exe == OFFLINE:
                self.assertEqual([Path(p) for p in args],[ROOT/"draft-port.cjs"])
                return await original("node",str(STUB),str(self.log),self.mode,json.dumps(self.answers),**kw)
            # Only the bundled native fixture, local OCR and Playwright are
            # allowed to launch independently. Never run an actual dsh target.
            if args and str(args[0]).endswith("draft-port.cjs"):
                self.fail("unmocked target bridge")
            return await original(exe,*args,**kw)

        gate = patch.object(asyncio,"create_subprocess_exec",substitute)
        gate.start()
        self.addCleanup(gate.stop)

    def budget(self,n,fn=None):
        async def grant(png,goal):
            self.granted.append((hashlib.sha256(png).hexdigest(),goal))
            return True
        return DeepSeekTarget(max_calls=n,authorize_upload=fn or grant,allow_upload=True)

    def requests(self):
        if not self.log.exists():
            return []
        return [x for x in map(json.loads,self.log.read_text().splitlines()) if x["type"]=="request"]

    async def visit(self,**changes):
        async def capture():
            return self.rev,self.png
        async def recognize(png):
            return self.words
        async def tap(rev,x,y,deadline):
            self.taps.append((rev,x,y))
            self.rev += 1
            self.png,self.words = synthetic(table=True)
            return True
        panel = PixelChecklist(record="Q",overview="Menu",capture=capture,tap=tap,recognize=recognize)
        opts = dict(target=self.target,record="Q",goal="Review two panels",steps=STEPS,
                    authority=lambda:self.owner,authorize=yes,permit=yes,verify=yes,node=OFFLINE)
        return await run_pixels(panel,**{**opts,**changes})

    async def test_refusal_and_owner_change_before_export(self):
        async def refuse(*_):
            return False
        r = await self.visit(target=self.budget(1,refuse))
        self.assertEqual((r["reason"],r["grants"],self.requests()),("harness-denied",0,[]))

        async def revoke(*_):
            self.owner = "another"
            return True
        r = await self.visit(target=self.budget(1,revoke))
        self.assertEqual((r["reason"],r["grants"],self.requests(),self.taps),("authority-changed",0,[],[]))

    async def test_fresh_pixels_after_inference_before_any_input_permission(self):
        requested=[]
        async def permit(*args):
            requested.append(args)
            return True
        async def change_after_inference(surface,revision):
            if self.requests():
                self.rev += 1
            return await current(surface,revision)
        current=PixelChecklist.current_png
        with patch.object(PixelChecklist,"current_png",change_after_inference):
            r=await self.visit(permit=permit)
        self.assertEqual((r["reason"],r["grants"],requested,self.taps),("view-changed",1,[],[]))
        self.assertEqual(r["inputs"],[])

    async def test_reject_wrong_menu_reply_and_failed_preflight(self):
        self.answers=["Not on this screen"]
        r=await self.visit()
        self.assertEqual((r["reason"],r["grants"],self.taps),("no-section",1,[]))
        self.mode="profile-error"
        r=await self.visit()
        self.assertEqual((r["reason"],r["grants"],self.taps),("harness-isolation",0,[]))

    async def test_screen_changes_during_authorization(self):
        async def change(*_):
            self.rev += 1
            return True
        r = await self.visit(target=self.budget(1,change))
        self.assertEqual((r["reason"],r["grants"],self.requests(),self.taps),("view-changed",0,[],[]))

    async def test_changed_pixels_after_grant_cannot_dispatch(self):
        async def change(*_):
            self.png,self.words = synthetic(offset=7)
            return True
        r = await self.visit(permit=change)
        self.assertEqual((r["reason"],r["grants"],len(self.requests()),self.taps),("view-changed",1,1,[]))

    async def test_wrong_row_never_becomes_a_click(self):
        self.answers[1]="Alpha"
        r=await self.visit()
        self.assertEqual((r["status"],r["reason"],r["grants"],len(self.taps)),("inspect","no-row",2,1))
        self.assertEqual([e["kind"] for e in r["harness"]],["open","pick"])

    async def test_budget_and_stop_preserve_previous_grants(self):
        self.mode="stop"
        target=self.budget(1)
        r=await self.visit(target=target)
        self.assertEqual((r["reason"],r["grants"],self.taps),("agent-declined",1,[]))
        r=await self.visit(target=target)
        self.assertEqual((r["reason"],r["grants"],len(self.requests())),("harness-budget",0,1))

    async def test_wrong_task_cannot_use_a_learned_fragment(self):
        skill=Checklist(FragmentMemory(STEPS),{},2,lambda:self.owner,self.owner,"Other",STEPS)
        r=await self.visit(skill=skill)
        self.assertEqual((r["reason"],skill.remaining,self.taps,self.requests()),("task-changed",2,[],[]))

    async def test_local_prefix_opens_without_a_provider(self):
        memory=FragmentMemory(STEPS)
        for n in range(3):
            memory.commit(tuple(STEPS),[False,False],{k:bytes([n])*32 for k in STEPS})
        rules={k:([dict(column="Rank",kind="number"),dict(column="OK",kind="flag")],
                  dict(op="max",key="Rank")) for k in STEPS}
        skill=Checklist(memory,rules,2,lambda:self.owner,self.owner,"Review two panels",STEPS)
        async def only_open(view,kind,label):
            return kind=="open"
        r=await self.visit(skill=skill,permit=only_open)
        self.assertEqual((len(self.taps),r["reason"],self.log.exists(),r["harness"]),(1,"denied",False,[]))

    async def test_cancellation_closes_active_child_and_keeps_grant(self):
        self.mode="stall"
        task=asyncio.create_task(self.visit())
        try:
            for _ in range(300):
                if self.requests():
                    break
                await asyncio.sleep(.02)
            self.assertTrue(self.requests())
        finally:
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
        self.assertEqual((self.target.grants,self.taps),(1,[]))
        self.assertFalse(Path(self.requests()[0]["view"]).exists())

    @unittest.skipUnless(sys.platform=="darwin" and shutil.which("swiftc"),"requires macOS and Swift")
    async def test_native_practice_under_one_budget_without_browser(self):
        from checklist_fixture import Preview, STEPS as names, build
        from desktop_practice import practice_draft, _expected, GOAL
        from reflexloop_practice import DesktopPractice

        async def review(final, tables):
            # The recording is disclosed only once input is permanently sealed.
            frames=(await host.request("finish"))["frames"]
            return (len(frames)==15 and frames[-1]["done"]==expected and
                    [v["rows"] for v in frames[1::2]]==[[list(r) for r in t.rows] for t in tables])

        authority=lambda:"local"
        skill=DesktopPractice(goal=GOAL,steps=names,authority=authority,review=review,reversible_draft=True)
        app,ocr=await build(self.tmp)
        target=self.budget(61)
        primary, retry=VisionWorker(ocr,english=True),VisionWorker(ocr)
        try:
            for i,grants in enumerate([14,14,14,11,4,4]):
                record=f"Desktop-{i+1}"
                sections=practice_draft(i)
                expected=_expected(i,sections)
                self.answers=[]
                for j,(title,row) in enumerate(expected):
                    if i<3 or j not in (2,3,4):
                        self.answers.append(title)
                    if i<4:
                        self.answers.append(row)
                p=await asyncio.create_subprocess_exec(str(app),"--pixels",stdin=-1,stdout=-1,limit=12*1024**2)
                host=Preview(p)
                async def capture():
                    result=await host.request("image")
                    return result["revision"],base64.b64decode(result["png"],validate=True)
                async def tap(revision,x,y,deadline):
                    return await host.request("tap",revision=revision,x=x,y=y,deadline=deadline)=={"ok":True}
                try:
                    await host.request("load",record=record,sections=sections)
                    panel=PixelChecklist(record=record,overview="Preview",capture=capture,tap=tap,
                                         recognize=primary,retry=retry,reuse_receipt_titles=True)
                    r=await run_pixels(panel,target=target,record=record,goal=GOAL,steps=names,
                                       authority=authority,authorize=yes,permit=yes,verify=yes,
                                       skill=skill,node=OFFLINE,within_ms=60000)
                    self.assertEqual((r["status"],r["mode"],r["grants"]),("done","practice",grants),r)
                    self.assertEqual(r["practice"]["records"],i+1)
                    self.assertTrue(all(x["matched"] for x in r["shadow"]))
                finally:
                    p.stdin.close()
                    await asyncio.wait_for(p.wait(),5)
        finally:
            await primary.close()
            await retry.close()
        self.assertEqual((target.remaining,len(self.requests())),(0,61))
        for req in self.requests():
            self.assertNotIn("shadow",req["prompt"].lower())
            self.assertNotIn("Route 3.1",req["prompt"])
            self.assertNotIn("Route 4.3",req["prompt"])

    @unittest.skipUnless(sys.platform=="darwin" and async_playwright and shutil.which("swiftc"),
                         "requires macOS, Swift and Chromium")
    async def test_native_direct_and_reuse_same_inputs_receipts_and_teacher_frames(self):
        from checklist_agent import draft, Preview, STEPS as names
        from fragment_agent import PAGES, sections, expected, data
        from journey_agent import open_ticket, ROOT as route, allow
        from reflexloop_routine import DraftRoutine
        from pixel_checklist_agent import build
        # Scripted labels go through the same target-only port in both environments.
        # The policy, prompts and actual UI events do not receive the answer list.
        self.answers=[]
        for i in range(4):
            for j,name in enumerate(sections(i)):
                if i<3 or j not in (2,3,4):
                    self.answers.append(name)
                self.answers.append(expected(i,name))
        self.assertEqual(len(self.answers),53)
        self.target=self.budget(53+14+4)
        async with async_playwright() as pw:
            browser=await pw.chromium.launch(headless=True)
            try:
                ctx=await browser.new_context(offline=True,service_workers="block")
                async with DraftRoutine(
                    goal="Prepare a delivery quote",steps=names,record_route=route,scope="offline-port",
                    node=OFFLINE,authority=lambda:"demo",reversible_draft=True,allow_screenshots=True,
                    discover_pages=True,navigate_from_image=True,deepseek=self.target,learn_fragments=True,
                    approve=allow,permit_navigation=yes,permit_step=yes,verify_complete=yes) as source:
                    for i in range(4):
                        page,key,_,events=await open_ticket(ctx,i,opaque=True,pages=PAGES,data=data)
                        try:
                            r=await source.run(page,record_id=key,reuse=True,within_ms=60000)
                            self.assertEqual(r["status"],"done",r)
                            self.assertEqual([e[2] for e in events if e[0]=="select"],
                                             [expected(i,k) for k in sections(i)])
                        finally:
                            await page.close()
                    skill=await source.take_checklist()
            finally:
                await browser.close()
        self.assertEqual((self.target.remaining,len(self.requests())),(18,53))
        app,ocr=await build(self.tmp)
        order=["Address","Items","Route","Carrier","Packaging","Pickup","Insurance"]
        rows=[k+" 6."+("3" if k=="Packaging" else "4") for k in order]
        runs=[]
        for reuse in (False,True):
            self.answers=(order[:2]+order[-2:] if reuse else [v for pair in zip(order,rows) for v in pair])
            p=await asyncio.create_subprocess_exec(str(app),"--pixels",stdin=-1,stdout=-1,limit=12*1024**2)
            host=Preview(p)
            primary, retry=VisionWorker(ocr,english=True),VisionWorker(ocr)
            taps,images=[],{}

            async def capture():
                frame=await host.request("image")
                self.assertEqual(set(frame),{"png","revision"})
                rev,png=frame["revision"],base64.b64decode(frame["png"],validate=True)
                self.assertEqual(images.setdefault(rev,png),png)
                return rev,png

            async def tap(rev,x,y,deadline):
                taps.append((rev,x,y))
                return await host.request("tap",revision=rev,x=x,y=y,deadline=deadline)=={"ok":True}

            async def permit(view,kind,label):
                if kind=="open":
                    return label in view.available
                col=view.columns.index("Eligible")+1
                return any(row[0]==label and row[col]=="true" for row in view.rows)

            async def verify(view):
                return len(view.done)==7 and not view.available

            try:
                await host.request("load",record="Desktop-6",sections=draft(5))
                surface=PixelChecklist(record="Desktop-6",overview="Preview",capture=capture,tap=tap,
                                       recognize=primary,retry=retry)
                r=await run_pixels(surface,target=self.target,record="Desktop-6",steps=names,
                                   goal="Prepare a delivery quote",authority=lambda:"demo",
                                   authorize=yes,permit=permit,verify=verify,skill=skill if reuse else None,
                                   within_ms=60000,node=OFFLINE)
                states=(await host.request("finish"))["frames"]
                self.assertEqual(r["status"],"done",r)
                self.assertEqual(r["grants"],4 if reuse else 14)
                self.assertEqual([e["revision"] for e in r["harness"]],
                                 [1,3,11,13] if reuse else list(range(1,15)))
                self.assertEqual(states[-1]["done"],[list(pair) for pair in zip(order,rows)])
                self.assertTrue(all(e["confirmed"] for e in r["events"]))
                self.assertEqual([v["revision"] for v in r["inputs"]],list(range(1,15)))
                self.assertTrue(0 < r["teacherPathNs"] <= r["elapsedNs"])
                self.assertEqual(r["teacherPathNs"],sum(v["elapsedNs"] for v in r["harness"]))
                previous=0
                for v in r["inputs"]:
                    self.assertTrue(v["accepted"])
                    self.assertTrue(previous <= v["dispatchNs"] <= v["returnedNs"] <= r["elapsedNs"])
                    previous=v["returnedNs"]
                self.assertEqual((len(taps),len(states),len(images)),(14,15,15))
                runs.append((taps,images,states))
            finally:
                p.stdin.close()
                await primary.close()
                await retry.close()
                await asyncio.wait_for(p.wait(),5)
        self.assertEqual(runs[0],runs[1])
        self.assertEqual(self.target.remaining,0)
        self.assertEqual(len(self.requests()),71)
        self.assertEqual(self.granted[53+14:],[self.granted[53+i] for i in (0,2,10,12)])
        for (digest,prompt),req in zip(self.granted,self.requests(),strict=True):
            self.assertEqual(req["hash"],digest)
            self.assertIn(json.dumps(prompt,ensure_ascii=False),req["prompt"])
            self.assertNotIn("6.4",req["prompt"])
            self.assertNotIn("Desktop-6",req["prompt"])
            self.assertNotIn("109",req["prompt"])
            self.assertFalse(Path(req["view"]).exists())
