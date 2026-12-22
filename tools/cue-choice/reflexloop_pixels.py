"""PNG-only checklist adapter for exclusive, reversible, text-based surfaces.

Expected visual structure: heading, optional two receipt lines, then a menu
column or a table with a button column. No target-side widget handles.
"""
import asyncio
from dataclasses import dataclass
import hashlib
from io import BytesIO
import json
import struct

from PIL import Image, ImageDraw
if __package__:
    from .reflexloop_checklist import _need, _name, _names, _Stop
    from .reflexloop_menu import ReturningMenu
else:
    from reflexloop_checklist import _need, _name, _names, _Stop
    from reflexloop_menu import ReturningMenu


@dataclass(frozen=True)
class Word:
    text: str
    x: int
    y: int
    width: int
    height: int

    @property
    def center(self):
        return self.x+self.width//2, self.y+self.height//2


def _bands(frame, size, *, heading_image=None):
    _need((frame["width"],frame["height"]) == size and 1 <= len(frame["lines"]) <= 256, "ocr-size")
    words = []
    for line in frame["lines"]:
        x,y,w,h = (line[k] for k in ("x","y","width","height"))
        _need(all(type(v) is int for v in (x,y,w,h)) and 0<=x<x+w<=size[0]
              and 0<=y<y+h<=size[1] and 0.5<=line["confidence"]<=1, "ocr-uncertain")
        words.append(Word(_name(line["text"]),x,y,w,h))
    rows = []
    for word in sorted(words,key=lambda z:z.center[1]):
        if not rows or word.center[1]-rows[-1][0].center[1] > 0.60*min(rows[-1][0].height,word.height):
            rows.append([])
        rows[-1].append(word)
    for row in rows:
        row.sort(key=lambda z:z.x)
        for a,b in zip(row,row[1:]):
            overlap=a.x+a.width-b.x
            if overlap>0:
                # The title is never a target. A narrow, completely white
                # strip shared by two heading boxes carries no text.
                _need(heading_image is not None and row is rows[0]
                      and 4*overlap<=min(a.height,b.height)
                      and heading_image.crop((b.x,min(a.y,b.y),a.x+a.width,
                                              max(a.y+a.height,b.y+b.height))).getextrema()==(255,255),
                      "ocr-overlap")
    return rows


def _coverage(image, words):
    # Fail on unaccounted dark text, including a complete missing table row.
    # This deliberately only handles light, uncluttered surfaces.
    mask = image.point(lambda p:255 if p<180 else 0)
    draw = ImageDraw.Draw(mask)
    for word in words:
        pad = max(2,word.height//4)
        x,y = word.x,word.y
        draw.rectangle((x-pad,y-pad,x+word.width+pad,y+word.height+pad),fill=0)
    _need(mask.getbbox() is None, "unread-ink")


def _button(image, word):
    # Require flat light-grey fill on both sides of the printed label.
    x,y=word.center
    delta=max(3,word.height//2)
    left,right=word.x-delta,word.x+word.width+delta
    _need(0<=left<right<image.width,"button-unconfirmed")
    for u in (left,right):
        for v in (y-delta//2,y,y+delta//2):
            _need(190<=image.getpixel((u,v))<=248,"button-unconfirmed")
    return x,y


def _header(row):
    return " ".join(w.text for w in row).replace("|","/").replace(" /","/").replace("/ ","/")


def _parse_panel(image, bands, record, overview, expected, menu, active):
    rows = list(bands)
    _need(_header(rows.pop(0)) == record+"/"+(active or overview), "wrong-heading")
    done=[]
    if expected:
        _need(len(rows)>=2, "missing-receipt")
        titles, picks = rows[:2]
        _need(len(titles)==len(picks)==len(expected), "missing-receipt")
        for a,b in zip(titles,picks):
            _need(abs(a.x-b.x)<=max(a.height,b.height), "receipt-misaligned")
            done.append([a.text,b.text])
        _need(done==expected,"wrong-receipt")
        rows=rows[2:]
    if active is None:
        _need(all(len(row)==1 for row in rows), "unexpected-content")
        available=list(_names([row[0].text for row in rows]))
        _need(menu is None or menu==available, "menu-changed")
        columns, cells=[],[]
    else:
        _need(len(rows)>=3 and active in menu,"missing-table")
        headers = rows.pop(0)
        columns = list(_names([w.text for w in headers]))
        _need(1<=len(columns)<=8 and 2<=len(rows)<=16, "table-size")
        for row in rows:
            _need(len(row)==len(headers)+1, "missing-cell")
            _need(row[0].x+row[0].width < headers[0].x, "column-overlap")
            for value,col in zip(row[1:],headers):
                _need(abs(value.x-col.x)<=max(value.height,col.height),"column-misaligned")
        cells=[[w.text for w in row] for row in rows]
        available=list(menu)
    _names([row[0].text for row in rows])
    if rows:
        centers=[row[0].center[0] for row in rows]
        _need(max(centers)-min(centers)<=max(row[0].height for row in rows),"button-misaligned")
    points={row[0].text:_button(image,row[0]) for row in rows}
    _coverage(image,[word for row in bands for word in row])
    return dict(record=record,active=active,available=available,done=done,
                clear=True,columns=columns,rows=cells),points


def _compatible(first, second):
    # A retry may supply an omitted label. Never replace a legible token,
    # even when the second reading would produce an unambiguous choice.
    _need(_header(first[0])==_header(second[0]),"ocr-conflict")
    remaining=[w for row in second[1:] for w in row]
    for a in (w for row in first[1:] for w in row):
        matches=[b for b in remaining if a.text==b.text and
                 max(abs(x-y) for x,y in zip(a.center,b.center)) <= min(a.height,b.height)//2]
        _need(len(matches)==1,"ocr-conflict")
        remaining.remove(matches[0])


def _patch(image, word):
    # Include a margin around the word. Hash the RGB pixels before conversion
    # to grey, so a colour change with the same brightness cannot slip through.
    pad=max(4,word.height//3)
    box=(word.x-pad,word.y-pad,word.x+word.width+pad,word.y+word.height+pad)
    if min(box)<0 or box[2]>image.width or box[3]>image.height:
        return None
    return hashlib.sha256(image.crop(box).convert("RGB").tobytes()).digest()


def _overlap(a,b):
    dx=min(a.x+a.width,b.x+b.width)-max(a.x,b.x)
    dy=min(a.y+a.height,b.y+b.height)-max(a.y,b.y)
    intersection=max(0,dx)*max(0,dy)
    return intersection/(a.width*a.height+b.width*b.height-intersection)


def _repair_titles(image, frame, history):
    # Only previously verified static receipt headings. Never invent a
    # missing box or substitute a current option, receipt value or score.
    lines=[]
    repaired=set()
    for line in frame["lines"]:
        if not 0<=line["confidence"]<0.5:
            lines.append(line)
            continue
        x,y,w,h=(line[k] for k in ("x","y","width","height"))
        _need(all(type(n) is int for n in (x,y,w,h)) and 0<=x<x+w<=image.width
              and 0<=y<y+h<=image.height,"ocr-uncertain")
        weak=Word(line["text"],x,y,w,h)
        matches=[word for word,digest,count,size in history.values()
                 if count>=2 and size==image.size and _overlap(weak,word)>=0.55
                 and _patch(image,word)==digest]
        _need(len(matches)==1 and matches[0].text not in repaired,"ocr-uncertain")
        word=matches[0]
        repaired.add(word.text)
        lines.append(dict(**vars(word),confidence=0.5))
    return dict(frame,lines=lines),repaired


def _title_history(image, frame, bands, history):
    confident={Word(l["text"],l["x"],l["y"],l["width"],l["height"])
               for l in frame["lines"] if l["confidence"]==1}
    new={}
    for word in bands[1]:
        if word not in confident:
            continue
        digest=_patch(image,word)
        if digest is None:
            continue
        count=1
        if word.text in history:
            old,prior,seen,size=history[word.text]
            if size==image.size and _overlap(old,word)>=0.7 and _patch(image,old)==prior:
                count=seen+1
        new[word.text]=(word,digest,count,image.size)
    return new


class VisionWorker:
    """One framed local Vision OCR process. No screen capture and no network."""
    def __init__(self, executable, *, english=False):
        self._args = [str(executable),"--worker"] + (["--english"] if english else [])
        self._proc = None
        self._seq = 0
        self._busy = self._closed = False

    async def __call__(self, png):
        _need(not self._busy and not self._closed and 33<=len(png)<=8*1024**2,"ocr-unavailable")
        self._busy = True
        try:
            if self._proc is None:
                self._proc=await asyncio.create_subprocess_exec(*self._args,stdin=asyncio.subprocess.PIPE,
                                                                stdout=asyncio.subprocess.PIPE)
            self._seq += 1
            p=self._proc
            p.stdin.write(struct.pack(">II",self._seq,len(png))+png)
            await p.stdin.drain()
            seq,n=struct.unpack(">II",await p.stdout.readexactly(8))
            _need(seq==self._seq and 0<n<=1024**2,"ocr-reply")
            return json.loads(await p.stdout.readexactly(n))
        except BaseException:
            await self.close()
            raise
        finally:
            self._busy=False

    async def close(self):
        self._closed = True
        if self._proc:
            self._proc.stdin.close()
            try:
                await asyncio.wait_for(self._proc.wait(),2)
            except asyncio.TimeoutError:
                self._proc.kill()
                await self._proc.wait()


class PixelChecklist:
    """Single-record bridge. Capture returns (revision, png). Tap consumes
    (expected_revision, pixel_x, pixel_y, monotonic_deadline_ns) atomically.
    No selection label crosses the tap interface. Recreate for each draft.
    """
    def __init__(self, *, record, overview, capture, tap, recognize, retry=None, reuse_receipt_titles=False,
                 incremental_menu=False):
        self.record, self.overview = _name(record),_name(overview)
        _need(not any(c in record+overview for c in "/|"))
        self._capture,self._tap,self._recognize,self._retry=capture,tap,recognize,retry
        self._active=self._menu=self._cache=None
        self._expected=[]
        self._points={}
        self._next=None
        self._closed=False
        self._busy=False
        _need(type(reuse_receipt_titles) is bool)
        _need(type(incremental_menu) is bool)
        self._incremental=incremental_menu
        self._template=None
        self.menu_reads=[]
        self._reuse_titles=reuse_receipt_titles
        self._titles={}
        self.title_reuses=[]
        self.scans=self.retries=self.hits=0

    async def _decode(self, png):
        _need(type(png) is bytes and 33<=len(png)<=8*1024**2 and png[:8]==b"\x89PNG\r\n\x1a\n","invalid-frame")
        with Image.open(BytesIO(png),formats=["PNG"]) as raw:
            _need(raw.width*raw.height<=8*1024**2 and max(raw.size)<=8192 and not raw.is_animated,"invalid-frame")
            _need("transparency" not in raw.info and ("A" not in raw.getbands()
                  or raw.getchannel("A").getextrema()==(255,255)),"transparent-frame")
            image=raw.convert("L")
            remember_titles=self._reuse_titles and self._expected
            rgb=raw.convert("RGB") if (remember_titles or (self._incremental and self._active is None)) else None
        self.scans+=1
        args=(self.record,self.overview,self._expected,self._menu,self._active)
        if self._template is not None and self._active is None:
            part=self._template.locate(rgb,self._menu)
            event=dict(scan=self.scans,origin=part.origin,size=part.size,verified=False)
            self.menu_reads.append(event)
            frame=await self._recognize(part.png)
            lines=_bands(frame,part.size)
            first=self._template.assemble(part,lines)
            answer=_parse_panel(image,first,*args)
            self._template.accept(part,first)
            event["verified"]=True
            # A reused title is not an independent full-image observation.
            self._titles={}
            return answer
        frame=await self._recognize(png)
        repaired=set()
        if rgb is not None and self._titles:
            frame,repaired=_repair_titles(rgb,frame,self._titles)
        first=_bands(frame,image.size,heading_image=image)
        try:
            answer=_parse_panel(image,first,*args)
        except _Stop as e:
            if self._retry is None or str(e) not in ("missing-cell","unread-ink"):
                raise
            self.retries+=1
            frame=await self._retry(png)
            second=_bands(frame,image.size,heading_image=image)
            _compatible(first,second)
            answer=_parse_panel(image,second,*args)
            first=second
        if self._incremental and self._menu is None:
            self._template=ReturningMenu.learn(rgb,first)
        if remember_titles:
            _need(repaired<={w.text for w in first[1]},"ocr-uncertain")
            self._titles=_title_history(rgb,frame,first,self._titles)
            if repaired:
                self.title_reuses.append(dict(scan=self.scans,labels=sorted(repaired)))
        return answer

    async def read(self):
        _need(not self._closed and not self._busy,"pixel-session-closed")
        self._busy=True
        try:
            rev,png=await self._capture()
            _need(type(rev) is int and 0<=rev<2**53 and type(png) is bytes,"invalid-frame")
            signature=hashlib.sha256(png).digest()
            if self._cache:
                prior,digest,saved=self._cache
                _need(rev==prior and signature==digest,"view-changed")
                self.hits+=1
                return json.loads(saved)
            _need(self._next is None or rev==self._next,"revision-mismatch")
            view,self._points=await self._decode(png)
            view["revision"]=rev
            if self._menu is None:
                self._menu=list(view["available"])
            self._cache=(rev,signature,json.dumps(view))
            return view
        except BaseException:
            self._closed=True
            raise
        finally:
            self._busy=False

    async def current_png(self, revision):
        """Recapture only the currently decoded, unchanged, unspent view."""
        _need(not self._closed and not self._busy and self._cache is not None, "pixel-session-closed")
        self._busy=True
        try:
            rev,png=await self._capture()
            _need(type(rev) is int and revision==rev==self._cache[0] and type(png) is bytes
                  and hashlib.sha256(png).digest()==self._cache[1], "view-changed")
            return png
        except BaseException:
            self._closed=True
            raise
        finally:
            self._busy=False

    async def press(self, revision, kind, title, deadline):
        _need(not self._closed and not self._busy and self._cache is not None,"pixel-session-closed")
        _need(self._cache[0]==revision and kind==("open" if self._active is None else "pick")
              and title in self._points,"invalid-tap")
        self._busy=True
        self._closed=True
        try:
            point=self._points[title]
            self._cache=None
            if await self._tap(revision,*point,deadline) is not True:
                return False
            if kind=="open":
                self._active=title
            else:
                self._expected.append([self._active,title])
                self._menu.remove(self._active)
                self._active=None
            self._next=revision+1
            self._closed=False
            return True
        finally:
            self._busy=False
