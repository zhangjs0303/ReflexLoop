"""Offline, synthetic tests for the PNG-only checklist port."""
import asyncio
import base64
from io import BytesIO
from pathlib import Path
import shutil
import sys
import tempfile
import time
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from reflexloop_checklist import _Stop
try:
    from PIL import Image, ImageDraw
except ModuleNotFoundError:
    Image = None
else:
    from reflexloop_pixels import PixelChecklist
try:
    from playwright.async_api import async_playwright
except ModuleNotFoundError:
    async_playwright = None


def synthetic(*, table=False, offset=0, scale=1, opaque=True):
    image=Image.new("RGB", (700,320), "white")
    paint=ImageDraw.Draw(image)
    lines=[]

    def add(text, x, y, button=False):
        if button:
            paint.rectangle((x-20,y-5,x+90,y+23),fill="#ededed")
        paint.text((x,y),text,fill="black")
        lines.append(dict(x=x*scale,y=y*scale,width=65*scale,height=16*scale,text=text,confidence=1))

    add("Q / "+("Alpha" if table else "Menu"),40,12)
    for i, name in enumerate(["Blue","Red","Gold"] if table else ["Alpha","Beta"]):
        add(name,90+offset,110+i*50,True)
    if table:
        add("Rank",300+offset,65)
        add("OK",490+offset,65)
        for i,n in enumerate(["45","7","33"]):
            add(n,300+offset,110+i*50)
            add("true",490+offset,110+i*50)
    if not opaque:
        paint.rectangle((580,210,590,220),fill="black")
    image=image.resize((700*scale,320*scale),Image.Resampling.NEAREST)
    buf=BytesIO()
    image.save(buf,"PNG")
    return buf.getvalue(),dict(width=image.width,height=image.height,lines=lines[::-1])


@unittest.skipUnless(Image,"Pillow required")
class PixelPort(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.rev=1
        self.png,self.frame=synthetic()
        self.taps=[]
        self.retries=0
        self.host=PixelChecklist(record="Q",overview="Menu",capture=self.capture,tap=self.tap,
                                 recognize=self.recognize,retry=self.retry)

    async def capture(self):
        return self.rev,self.png

    async def recognize(self,png):
        self.assertEqual(png,self.png)
        return self.frame

    async def retry(self,png):
        self.retries+=1
        return self.extra

    async def tap(self,rev,x,y,deadline):
        self.taps.append((rev,x,y))
        self.rev+=1
        return True

    async def open(self):
        view=await self.host.read()
        self.assertEqual(view["available"],["Alpha","Beta"])
        self.assertTrue(await self.host.press(self.rev,"open","Alpha",time.monotonic_ns()+10**9))
        self.png,self.frame=synthetic(table=True)

    async def test_new_offsets_scale_and_reversed_ocr_order(self):
        self.png,self.frame=synthetic(scale=2,offset=37)
        await self.open()
        self.assertEqual(self.taps,[(1,319,236)])
        self.png,self.frame=synthetic(table=True,offset=25)
        row=await self.host.read()
        self.assertEqual(row["rows"][1],["Red","7","true"])
        await self.host.press(2,"pick","Red",time.monotonic_ns()+10**9)
        self.assertEqual(self.taps[-1],(2,147,168))

    async def test_cache_needs_identical_bytes_and_revision(self):
        view=await self.host.read()
        view["available"].pop()
        self.assertEqual((await self.host.read())["available"],["Alpha","Beta"])
        self.assertEqual((self.host.scans,self.host.hits),(1,1))
        self.png,_=synthetic(offset=12)
        with self.assertRaisesRegex(_Stop,"view-changed"):
            await self.host.read()
        with self.assertRaises(_Stop):
            await self.host.press(1,"open","Alpha",time.monotonic_ns()+10**9)
        self.assertFalse(self.taps)

    async def test_unchanged_pixels_cannot_hide_version_change(self):
        await self.host.read()
        self.rev+=2
        with self.assertRaisesRegex(_Stop,"view-changed"):
            await self.host.read()

    async def test_unexplained_ink_never_turns_into_a_button(self):
        self.png,self.frame=synthetic(opaque=False)
        self.extra=self.frame
        with self.assertRaisesRegex(_Stop,"unread-ink"):
            await self.host.read()
        self.assertFalse(self.taps)

    async def test_retry_can_complete_but_not_rewrite(self):
        await self.open()
        _,self.extra=synthetic(table=True)
        self.frame["lines"]=[w for w in self.frame["lines"] if w["text"]!="7"]
        view=await self.host.read()
        self.assertEqual((view["rows"][1][1],self.retries),("7",1))

    async def test_conflicting_second_read_fails_closed(self):
        await self.open()
        _,self.extra=synthetic(table=True)
        self.frame["lines"]=[w for w in self.frame["lines"] if w["text"]!="7"]
        next(w for w in self.extra["lines"] if w["text"]=="45")["text"]="46"
        with self.assertRaisesRegex(_Stop,"ocr-conflict"):
            await self.host.read()
        self.assertEqual(len(self.taps),1)

    async def test_whole_missing_row_cannot_hide(self):
        await self.open()
        self.frame["lines"]=[w for w in self.frame["lines"] if w["y"]!=160]
        self.extra=self.frame
        with self.assertRaisesRegex(_Stop,"unread-ink"):
            await self.host.read()

    async def test_point_must_be_on_a_visible_button(self):
        self.frame["lines"][0]["x"]+=220
        with self.assertRaisesRegex(_Stop,"button-misaligned"):
            await self.host.read()

    async def test_plain_text_is_not_a_button(self):
        image=Image.open(BytesIO(self.png)).convert("RGB")
        image=image.point(lambda p:255 if p==237 else p)
        buf=BytesIO()
        image.save(buf,"PNG")
        self.png=buf.getvalue()
        with self.assertRaisesRegex(_Stop,"button-unconfirmed"):
            await self.host.read()

    async def test_wrong_record_in_heading(self):
        self.frame["lines"][-1]["text"]="Other / Menu"
        with self.assertRaisesRegex(_Stop,"wrong-heading"):
            await self.host.read()

    async def test_duplicate_labels_refused(self):
        self.frame["lines"][0]["text"]="Alpha"
        with self.assertRaisesRegex(_Stop,"ambiguous-control"):
            await self.host.read()

    async def test_missing_receipt_after_activation(self):
        await self.open()
        await self.host.read()
        await self.host.press(2,"pick","Red",time.monotonic_ns()+10**9)
        self.png,self.frame=synthetic()
        with self.assertRaisesRegex(_Stop,"wrong-receipt"):
            await self.host.read()


@unittest.skipUnless(sys.platform=="darwin" and shutil.which("swiftc") and Image and async_playwright,
                     "requires macOS, Swift, Playwright and Pillow")
class NativePixels(unittest.IsolatedAsyncioTestCase):
    async def test_blind_port_blocks_state_reads_named_actions_and_late_inputs(self):
        from checklist_agent import Preview, draft
        with tempfile.TemporaryDirectory() as d:
            app=Path(d)/"app"
            src=Path(__file__).resolve().parents[1]/"macos"/"ChecklistPreview.swift"
            proc=await asyncio.create_subprocess_exec("/usr/bin/swiftc","-parse-as-library",str(src),"-o",str(app))
            self.assertEqual(await proc.wait(),0)
            p=await asyncio.create_subprocess_exec(str(app),"--pixels",stdin=-1,stdout=-1,limit=1024**2)
            try:
                host=Preview(p)
                await host.request("load",record="a",sections=draft(4))
                image=await host.request("image")
                self.assertEqual(set(image),{"revision","png"})
                self.assertTrue(base64.b64decode(image["png"]).startswith(b"\x89PNG"))
                self.assertEqual(await host.read(),{"ok":False})
                deadline=time.monotonic_ns()+10**10
                self.assertFalse(await host.press(1,"open","Route",deadline))
                for args in [dict(x=1,y=1,revision=1,deadline=deadline),
                             dict(x=310,y=235,revision=0,deadline=deadline),
                             dict(x=310,y=235,revision=1,deadline=1),
                             dict(x=310,y=235,revision=1,deadline=deadline,title="Route")]:
                    self.assertEqual(await host.request("tap",**args),{"ok":False})
                audit=await host.request("finish")
                self.assertEqual(len(audit["frames"]),1)
                for op in ("finish","image","load","tap","read","press"):
                    self.assertEqual(await host.request(op),{"ok":False})
            finally:
                p.stdin.close()
                await asyncio.wait_for(p.wait(),5)

    async def test_real_ocr_and_native_hits_match_closed_transcript(self):
        from pixel_checklist_agent import practice
        result=await practice()
        self.assertTrue(result["passed"],[x['reason'] for x in result["desktop"]])
        for r in result["desktop"]:
            self.assertEqual(r["observed"],r["frames"])
            self.assertEqual(len(r["captures"]),30)
            self.assertEqual((r["scans"],r["cache_hits"]),(15,15))
            self.assertEqual(len(r["taps"]),14)
