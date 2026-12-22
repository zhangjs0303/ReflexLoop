"""Offline tests of caller-provided screenshot decisions. No provider account."""
import asyncio
from io import BytesIO
from pathlib import Path
import shutil
import sys
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]
sys.path[:0]=[str(ROOT),str(ROOT/"test")]
from test_pixel_checklist import Image, synthetic
if Image:
    from PIL.PngImagePlugin import PngInfo
    from reflexloop_pixels import PixelChecklist
    from reflexloop_pixel_harness import ScreenshotTarget, run_pixels
    from desktop_practice import practice_with_target


async def yes(*args):
    return True


@unittest.skipUnless(Image,"Pillow required")
class PythonTarget(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.png,self.words=synthetic()
        self.rev=1
        self.calls=[]
        self.taps=[]
        self.owner="tenant"
        self.steps={"Alpha":("Select the highest eligible rank",True),
                    "Beta":("Select the lowest eligible rank",True)}

    async def decide(self,png,prompt):
        self.calls.append((png,prompt))
        return None

    def target(self,fn=None,approve=yes,cap=1):
        return ScreenshotTarget(max_calls=cap,decide=fn or self.decide,authorize_image=approve,
                                allow_screenshots=True)

    async def visit(self,target):
        async def capture():
            return self.rev,self.png
        async def read(_):
            return self.words
        async def tap(rev,x,y,deadline):
            self.taps.append((rev,x,y))
            self.rev+=1
            self.png,self.words=synthetic(table=True)
            return True
        panel=PixelChecklist(record="Q",overview="Menu",capture=capture,tap=tap,recognize=read)
        with patch.object(asyncio,"create_subprocess_exec",side_effect=AssertionError("unexpected child")) as child:
            result=await run_pixels(panel,target=target,record="Q",goal="Any order",steps=self.steps,
                                    authority=lambda:self.owner,authorize=yes,permit=yes,verify=yes)
        child.assert_not_called()
        return result

    async def test_explicit_consent_and_positive_quota(self):
        with self.assertRaises(ValueError):
            ScreenshotTarget(max_calls=1,decide=self.decide,authorize_image=yes)
        for n in (True,-1,0,1.5):
            with self.assertRaises(ValueError):
                self.target(cap=n)
        with self.assertRaises(ValueError):
            await practice_with_target(self.target(),direct=1)

    async def test_same_normalized_bytes_and_no_answer_metadata(self):
        original=Image.open(BytesIO(self.png))
        meta=PngInfo()
        meta.add_text("note","secret-answer")
        buf=BytesIO()
        original.save(buf,format="PNG",pnginfo=meta)
        self.png=buf.getvalue()
        approvals=[]
        async def approve(png,prompt):
            approvals.append((png,prompt))
            return True
        r=await self.visit(self.target(approve=approve))
        self.assertEqual((r["provider"],r["grants"],r["reason"]),("python",1,"agent-declined"))
        self.assertEqual(approvals,self.calls)
        (png,prompt),=self.calls
        with Image.open(BytesIO(png)) as clean:
            self.assertEqual(clean.tobytes(),original.tobytes())
            self.assertEqual(clean.info,{})
        self.assertNotIn("Alpha",prompt)
        self.assertNotIn(b"secret-answer",png)
        self.assertFalse(self.taps)

    async def test_deny_and_revoke(self):
        async def deny(*args):
            return 1
        async def revoke(*args):
            self.owner="changed"
            return True
        for fn,reason in ((deny,"harness-denied"),(revoke,"authority-changed")):
            r=await self.visit(self.target(approve=fn))
            self.assertEqual((r["reason"],r["grants"]),(reason,0))
        self.assertFalse(self.calls or self.taps)

    async def test_pixels_changed_before_handing_to_agent(self):
        async def change(*_):
            self.png,self.words=synthetic(offset=4)
            return True
        r=await self.visit(self.target(approve=change))
        self.assertEqual((r["reason"],r["grants"],self.calls,self.taps),("view-changed",0,[],[]))

    async def test_pixels_changed_during_agent_call(self):
        async def change(*_):
            self.png,self.words=synthetic(offset=4)
            return "Alpha"
        r=await self.visit(self.target(change))
        self.assertEqual((r["reason"],r["grants"],self.taps),("view-changed",1,[]))

    async def test_invalid_action_and_unknown_label(self):
        for answer,reason in (({"x":13,"y":100},"invalid-target"),("Hidden","no-section")):
            async def choose(*_):
                return answer
            r=await self.visit(self.target(choose))
            self.assertEqual((r["reason"],r["grants"],self.taps),(reason,1,[]))

    async def test_one_shared_budget_and_no_automatic_retry(self):
        async def answer(*_):
            return "Alpha"
        t=self.target(answer)
        r=await self.visit(t)
        self.assertEqual((r["status"],r["reason"],t.remaining,len(self.taps)),("inspect","harness-budget",0,1))
        self.rev=1
        self.png,self.words=synthetic()
        self.taps.clear()
        r=await self.visit(t)
        self.assertEqual((r["reason"],r["grants"],self.taps),("harness-budget",0,[]))

    async def test_cancellation_spends_one_grant(self):
        start=asyncio.Event()
        async def hold(*_):
            start.set()
            await asyncio.Event().wait()
        t=self.target(hold)
        work=asyncio.create_task(self.visit(t))
        await asyncio.wait_for(start.wait(),3)
        work.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await work
        self.assertEqual((t.grants,self.taps),(1,[]))


@unittest.skipUnless(Image and sys.platform=="darwin" and shutil.which("swiftc"),"macOS, Swift and Pillow")
class Desktop(unittest.IsolatedAsyncioTestCase):
    async def test_independent_reader_never_uses_fixture_itinerary(self):
        from check_desktop_agent import check
        with patch("desktop_practice.sections",side_effect=AssertionError("private answer path")) as itinerary:
            batch=await check()
        itinerary.assert_not_called()
        rows=batch["records"]
        self.assertTrue(batch["passed"],[r["reason"] for r in rows])
        self.assertEqual((batch["grants"],batch["modelCalls"]),(49,0))
        self.assertEqual([r["grants"] for r in rows],[14,14,14,7,0,0])
        self.assertEqual([len(r["shadow"]) for r in rows],[0,0,7,7,0,0])
        for i,r in enumerate(rows,1):
            self.assertEqual(r["observed"],r["frames"])
            self.assertEqual((len(r["taps"]),r["practice"]["records"]),(14,i))
            self.assertTrue(all(e["confirmed"] for e in r["events"]))
            self.assertTrue(all(f["matched"] for f in r["shadow"]))
        for r in rows[-2:]:
            self.assertFalse(r["harness"])
            self.assertTrue(all(e["source"]=="local" for e in r["events"]))

    async def test_sealed_audit_rejects_wrong_eligible_choice_in_both_modes(self):
        from checklist_fixture import NAMES
        async def wrong(*_):
            return answers.pop(0)
        for direct in (False,True):
            target=ScreenshotTarget(max_calls=14,decide=wrong,authorize_image=yes,allow_screenshots=True)
            # Both candidate rows are eligible on the first draft. Only one is optimal.
            answers=[v for label in NAMES for v in (label,label+" 1.3")]
            with patch("desktop_practice.sections",side_effect=AssertionError("private answer path")):
                r=(await practice_with_target(target,count=1,direct=direct,incremental=True,compare=True))["records"][0]
            self.assertEqual(r["status"],"inspect",r["reason"])
            self.assertEqual(r["reason"],"direct-review-denied" if direct else "practice-review-denied")
            self.assertEqual((len(r["taps"]),r["retired"]),(14,True))
            if not direct:
                self.assertEqual(r["practice"]["records"],0)
