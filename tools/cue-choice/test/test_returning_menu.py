"""No network, global input or external applications."""
from pathlib import Path
import shutil
import tempfile
import sys
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from checklist_fixture import PreviewCapture
from reflexloop_checklist import _Stop
try:
    from PIL import Image, ImageDraw
except ModuleNotFoundError:
    Image=None
else:
    from reflexloop_menu import ReturningMenu
    from reflexloop_pixels import Word, _bands, _parse_panel


@unittest.skipUnless(Image,"requires Pillow")
class Menu(unittest.TestCase):
    def picture(self, labels, count=0):
        rgb=Image.new("RGB",(210,170),"white")
        pen=ImageDraw.Draw(rgb)
        pen.rectangle((10,5,35,14),fill="black")
        for n in range(count):
            x=32+n*60
            for y in (30,50):
                pen.rectangle((x,y,x+14,y+7),fill="black")
        for i,label in enumerate(labels):
            y=80+i*30
            pen.rectangle((5,y,105,y+17),fill=(220,220,220))
            pen.rectangle((35,y+4,35+ord(label)-60,y+11),fill="black")
        return rgb

    def setUp(self):
        self.initial=self.picture("ABC")
        self.bands=[[Word("R/Preview",10,5,26,10)]]+[
            [Word(label,35,84+30*i,12,8)] for i,label in enumerate("ABC")]
        self.menu=ReturningMenu.learn(self.initial,self.bands)
        self.rgb=self.picture("BC",1)
        self.part=self.menu.locate(self.rgb,"BC")

    def read(self,part,n=0):
        x,y=part.origin
        return [[Word(t,32+n*60-x,h-y,15,8)] for t,h in zip(("AB"[n],"12"[n]),(30,50))]

    def test_shift_rows_and_extend_history(self):
        rows=self.menu.assemble(self.part,self.read(self.part))
        self.assertEqual(rows[3][0].y,84)
        self.assertEqual(rows[4][0].y,114)
        self.menu.accept(self.part,rows)
        second=self.menu.locate(self.picture("C",2),"C")
        rows=self.menu.assemble(second,self.read(second,1))
        self.assertEqual(rows[1],[Word("A",32,30,15,8),Word("B",92,30,15,8)])
        self.assertEqual(rows[3][0],Word("C",35,84,12,8))

    def test_no_template_for_unknown_layout_or_duplicate_strips(self):
        for rgb in (self.picture("AB"),self.picture("AAB"),self.picture("ABC",1)):
            self.assertIsNone(ReturningMenu.learn(rgb,self.bands))

    def test_single_channel_changes_heading_button_or_overlay(self):
        for pos,reason in [((11,6),"heading"),((12,84),"button"),((196,150),"layout")]:
            rgb=self.rgb.copy()
            rgb.putpixel(pos,(rgb.getpixel(pos)[0]^1,*rgb.getpixel(pos)[1:]))
            with self.assertRaisesRegex(_Stop,reason):
                self.menu.locate(rgb,"BC")

    def test_single_pixel_in_previous_receipt(self):
        self.menu.accept(self.part,self.menu.assemble(self.part,self.read(self.part)))
        rgb=self.picture("C",2)
        rgb.putpixel((40,53),(0,1,0))
        with self.assertRaisesRegex(_Stop,"receipt-region-changed"):
            self.menu.locate(rgb,"C")

    def test_missing_button_reorder_and_no_new_receipt(self):
        for rgb in (self.picture("B",1),self.picture("CB",1),self.picture("BC")):
            with self.assertRaises(_Stop):
                self.menu.locate(rgb,"BC")

    def test_unexplained_ink_next_to_new_text(self):
        self.rgb.putpixel((166,31),(255,255,254))
        part=self.menu.locate(self.rgb,"BC")
        with self.assertRaisesRegex(_Stop,"unexpected-receipt"):
            self.menu.assemble(part,self.read(part))

    def test_extra_line_or_missing_read(self):
        self.rgb.putpixel((36,44),(0,0,0))
        with self.assertRaisesRegex(_Stop,"unexpected-receipt"):
            self.menu.locate(self.rgb,"BC")
        with self.assertRaisesRegex(_Stop,"unexpected-receipt"):
            self.menu.assemble(self.part,self.read(self.part)[:1])

    def test_wrong_receipt_never_committed(self):
        rows=self.menu.assemble(self.part,self.read(self.part))
        with self.assertRaisesRegex(_Stop,"wrong-receipt"):
            _parse_panel(self.rgb.convert("L"),rows,"R","Preview",[["A","2"]],["B","C"],None)
        self.assertEqual(self.menu.right,0)

    def test_weak_crop_ocr_rejected(self):
        frame=dict(width=self.part.size[0],height=self.part.size[1],
                   lines=[dict(text="A",confidence=.49,x=20,y=10,width=15,height=8)])
        with self.assertRaisesRegex(_Stop,"ocr-uncertain"):
            _bands(frame,self.part.size)


class Transport(unittest.IsolatedAsyncioTestCase):
    async def request(self,op,**args):
        self.calls.append((op,args))
        return self.reply

    def setUp(self):
        self.calls=[]
        self.stream=PreviewCapture(self,compare=True)

    async def test_requires_cached_render_and_same_revision(self):
        self.reply=dict(revision=1,unchanged=True)
        with self.assertRaises(RuntimeError):
            await self.stream()
        self.reply=dict(revision=1,png="YQ==")
        self.assertEqual(await self.stream(),(1,b"a"))
        self.reply=dict(revision=2,unchanged=True)
        with self.assertRaises(RuntimeError):
            await self.stream()
        self.assertEqual(self.stream.hits,0)

    async def test_unchanged_requires_exact_response(self):
        self.reply=dict(revision=1,png="YQ==")
        await self.stream()
        self.reply=dict(revision=1,unchanged=True,png="Yg==")
        with self.assertRaises(RuntimeError):
            await self.stream()
        self.reply=dict(revision=1,unchanged=True)
        self.assertEqual(await self.stream(),(1,b"a"))
        self.assertEqual(self.calls[-1],("compareImage",dict(revision=1)))
        self.assertEqual((self.stream.hits,self.stream.payload),(1,1))
        self.reply=dict(revision=1,png="Yg==")
        self.assertEqual(await self.stream(),(1,b"b"))

    async def test_no_shortcut_by_default(self):
        self.reply=dict(revision=1,unchanged=True)
        with self.assertRaises(RuntimeError):
            await PreviewCapture(self)()
        self.assertEqual(self.calls,[("image",{})])


@unittest.skipUnless(Image and sys.platform=="darwin" and shutil.which("swiftc"),"requires macOS, Pillow and Swift")
class Native(unittest.IsolatedAsyncioTestCase):
    async def test_fresh_renders_and_shifted_button_hits(self):
        from desktop_practice import practice
        with tempfile.TemporaryDirectory() as tmp:
            frames=Path(tmp)/"frames"
            result=await practice(incremental=True,compare=True,capture_dir=frames)
            sizes={}
            for path in frames.glob("*.png"):
                with Image.open(path) as png:
                    sizes[path.stem]=png.size
        records=result["records"]
        self.assertTrue(result["passed"],[(r["record"],r["reason"]) for r in records])
        self.assertEqual([len(r["questions"]) for r in records],[14,14,14,11,4,4])
        for r in records:
            self.assertEqual(len(r["captures"]),30)
            self.assertEqual(r["timing"]["unchanged"],15)
            self.assertEqual(r["observed"],r["frames"])
            self.assertEqual([m["scan"] for m in r["menuReads"]],list(range(3,16,2)))
            self.assertTrue(all(m["verified"] for m in r["menuReads"]))
            for t,view,event in zip(r["taps"],r["frames"][:-1],r["events"],strict=True):
                menu=event["kind"]=="open"
                labels=view["available"] if menu else [row[0] for row in view["rows"]]
                center=(114 if menu else 154)+42*labels.index(event["target"])
                self.assertTrue(t["accepted"] and t["revision"]==view["revision"])
                frame=r["captures"][2*(t["revision"]-1)]
                key=f"{r['record']}-{t['revision']:02}-{frame['sha256'][:12]}"
                width,height=sizes[key]
                self.assertTrue(18<(t["x"]+.5)*920/width<288)
                self.assertLess(abs((t["y"]+.5)*460/height-center),16)
