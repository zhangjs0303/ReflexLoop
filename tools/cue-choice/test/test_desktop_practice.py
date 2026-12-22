"""Offline incremental checklist regressions. No browser, model or user input."""
import asyncio
from pathlib import Path
import shutil
import sys
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from reflexloop_practice import DesktopPractice
from reflexloop_checklist import _Stop
from checklist_fixture import CASES
try:
    from PIL import Image
except ModuleNotFoundError:
    Image=None
else:
    from reflexloop_pixels import _bands, _repair_titles, _title_history, Word


async def yes(*args):
    return True


class Draft:
    def __init__(self,i,sample,*,dates=False,reverse=False,same_labels=False,forced_slot=False):
        self.key=f"R{i}"
        values,flags,_,target=CASES[sample]
        self.active=None
        self.rev=1
        self.done=[]
        self.headings=["Metric","Allowed"]
        self.rows=[]
        for j,(v,flag) in enumerate(zip(values,flags,strict=True)):
            label=("row" if same_labels else self.key)+"-"+str(j)
            value=f"2026-10-{25-v:02d}" if dates else str(v)
            self.rows.append([label,value,str(bool(flag)).lower()])
        self.answer=self.rows[target][0]
        if forced_slot:
            self.rows.insert(0,self.rows.pop(target))
        if reverse:
            self.headings.reverse()
            self.rows=[[k,y,x] for k,x,y in self.rows]

    async def read(self):
        return dict(record=self.key,revision=self.rev,available=[k for k in "BA" if k not in dict(self.done)],
                    active=self.active,done=list(self.done),clear=True,
                    rows=self.rows if self.active else [],columns=self.headings if self.active else [])

    async def press(self,rev,kind,label,deadline):
        if rev!=self.rev:
            return False
        self.rev+=1
        if kind=="open":
            self.active=label
        else:
            self.done.append([self.active,label])
            self.active=None
        return True


class PracticeTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.owner="desktop"
        self.accept=True
        self.memory=DesktopPractice(goal="Review both",steps=dict(A=("rank",True),B=("rank",True)),
                                    authority=lambda:self.owner,review=self.review,reversible_draft=True)
        self.calls=[]

    async def review(self,final,tables):
        self.assertEqual(len(tables),2)
        self.assertEqual(tuple(t.active for t in tables),tuple(k for k,_ in final.done))
        return self.accept

    async def visit(self,i,sample,**kw):
        host=Draft(i,sample,**kw)
        async def section(v):
            self.calls.append("menu")
            return sorted(v.available)[0]
        async def choose(v):
            self.calls.append("row")
            return host.answer
        self.calls=[]
        r=await self.memory.run(host,record=host.key,authorize=yes,choose_section=section,
                                choose_row=choose,permit=yes,verify=yes)
        if r["status"]=="done":
            self.assertEqual(host.done,[["A",host.answer],["B",host.answer]])
        return r

    async def test_shadow_then_local_then_audit_without_self_teaching(self):
        for i in range(4):
            r=await self.visit(i,i)
            self.assertEqual(r["status"],"done")
            self.assertEqual(len(self.calls),4 if i<3 else 2)
            self.assertEqual(r["practice"]["rows"]["A"]["checks"],[0,0,1,2][i])
        for i in range(4,9):
            r=await self.visit(i,4,reverse=bool(i%2))
            self.assertEqual(r["status"],"done")
            self.assertNotIn("row",self.calls)
            self.assertEqual(r["practice"]["rows"]["A"]["examples"],4)
        r=await self.visit(9,6)
        self.assertEqual(self.calls,["row","row"])
        self.assertEqual(r["practice"]["rows"]["A"]["uses"],0)
        self.assertEqual(r["practice"]["rows"]["A"]["examples"],5)

    async def test_minimum_date_and_reordered_fields(self):
        for i in range(5):
            r=await self.visit(i,i,dates=True,reverse=bool(i%2))
        self.assertEqual(self.calls,[])
        self.assertEqual(r["practice"]["rows"]["A"]["rule"]["op"],"min")

    async def test_relabelled_copies_never_build_shadow_or_links(self):
        for i in range(7):
            r=await self.visit(i,0,reverse=bool(i%2))
            self.assertEqual(len(self.calls),4)
            self.assertEqual(r["practice"]["rows"]["A"]["examples"],1)
            self.assertEqual(r["practice"]["transitions"][0]["examples"],1)
        duplicate=await self.visit(0,1)
        self.assertEqual((duplicate["reason"],self.calls),("duplicate-record",[]))

    async def test_constant_slot_remains_a_competing_explanation(self):
        for i in range(5):
            r=await self.visit(i,i,forced_slot=True)
            self.assertIn("row",self.calls)
        self.assertEqual(r["practice"]["rows"]["A"]["stage"],"learning")

    async def test_rejected_final_audit_leaves_no_partial_training(self):
        for i in range(3):
            await self.visit(i,i)
        prior=self.memory.summary()
        self.accept=False
        r=await self.visit(3,3)
        self.assertEqual((r["reason"],r["status"],r["retired"]),("practice-review-denied","inspect",True))
        self.assertEqual(r["practice"],dict(prior,retired=True))

    async def test_schema_change_stops_without_asking_for_a_different_rule(self):
        await self.visit(0,0)
        r=await self.visit(1,1,dates=True)
        self.assertEqual((r["reason"],len(r["events"]),self.calls),("schema-changed",1,["menu"]))
        self.assertEqual(r["practice"]["records"],1)

    async def test_revocation_after_seal_prevents_commit(self):
        async def revoke(*args):
            self.owner="other"
            return True
        self.memory._review=revoke
        r=await self.visit(0,0)
        self.assertEqual((r["reason"],r["practice"]["records"]),("authority-changed",0))

    async def test_cancel_while_reviewing(self):
        started=asyncio.Event()
        async def review(*args):
            started.set()
            await asyncio.Event().wait()
        self.memory._review=review
        task=asyncio.create_task(self.visit(0,0))
        await asyncio.wait_for(started.wait(),2)
        with self.assertRaises(ValueError):
            await self.visit(1,1)
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task
        self.assertTrue(self.memory.summary()["retired"])
        self.assertEqual(self.memory.summary()["records"],0)


@unittest.skipUnless(Image,"requires Pillow")
class ReceiptTests(unittest.TestCase):
    def setUp(self):
        self.im=Image.new("RGB",(300,200),"white")
        self.im.putpixel((41,60),(80,90,255))
        self.word=Word("Title",40,58,60,18)
        self.strong=dict(**vars(self.word),confidence=1)
        self.weak=dict(self.strong,text="Tifle",confidence=.3)
        self.confident=dict(width=300,height=200,lines=[self.strong])
        self.frame=dict(self.confident,lines=[self.weak])
        self.bands=[[],[self.word]]
        self.once=_title_history(self.im,self.confident,self.bands,{})
        self.twice=_title_history(self.im,self.confident,self.bands,self.once)

    def test_two_strong_title_observations_then_one_recovery(self):
        with self.assertRaisesRegex(_Stop,"ocr-uncertain"):
            _repair_titles(self.im,self.frame,self.once)
        fixed,titles=_repair_titles(self.im,self.frame,self.twice)
        self.assertEqual((fixed["lines"][0]["text"],titles),("Title",{"Title"}))
        self.assertFalse(_title_history(self.im,fixed,self.bands,self.twice))

    def test_one_rgb_pixel_in_margin_blocks_reuse(self):
        self.im.putpixel((39,57),(255,254,255))
        with self.assertRaisesRegex(_Stop,"ocr-uncertain"):
            _repair_titles(self.im,self.frame,self.twice)

    def test_no_missing_value_or_confident_text_replacement(self):
        strong=dict(self.frame,lines=[dict(self.weak,confidence=1)])
        self.assertEqual(_repair_titles(self.im,strong,self.twice),(strong,set()))
        absent=dict(self.frame,lines=[])
        self.assertEqual(_repair_titles(self.im,absent,self.twice),(absent,set()))
        other=dict(self.frame,lines=[dict(self.weak,y=120)])
        with self.assertRaisesRegex(_Stop,"ocr-uncertain"):
            _repair_titles(self.im,other,self.twice)

    def test_allow_narrow_white_title_overlap_only(self):
        image=self.im.convert("L")
        right=dict(self.strong,x=98,text="Preview")
        frame=dict(self.frame,lines=[self.strong,right])
        self.assertEqual(len(_bands(frame,image.size,heading_image=image)[0]),2)
        frame["lines"].append(dict(self.strong,y=10))
        with self.assertRaisesRegex(_Stop,"ocr-overlap"):
            _bands(frame,image.size,heading_image=image)
        frame["lines"].pop()
        image.putpixel((98,60),254)
        with self.assertRaisesRegex(_Stop,"ocr-overlap"):
            _bands(frame,image.size,heading_image=image)


@unittest.skipUnless(Image and sys.platform=="darwin" and shutil.which("swiftc"),"requires macOS, Pillow and Swift")
class Native(unittest.IsolatedAsyncioTestCase):
    async def test_native_cold_start(self):
        from desktop_practice import practice
        d=await practice()
        records=d["records"]
        self.assertTrue(d["passed"],[(r["record"],r["reason"]) for r in records])
        self.assertEqual([len(r["questions"]) for r in records],[14,14,14,11,4,4])
        self.assertTrue(all(r["frames"]==r["observed"] and len(r["frames"])==15 for r in records))
        self.assertEqual([len(r["shadow"]) for r in records],[0,0,7,7,0,0])
        self.assertTrue(all(f["matched"] for r in records for f in r["shadow"]))
        self.assertEqual(records[-1]["questions"],[["open",j] for j in (1,3,11,13)])
        self.assertEqual(records[-1]["frames"][-1]["done"][2],["Route","Route 6.4"])
