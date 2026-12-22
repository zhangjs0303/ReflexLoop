"""Recognize an append-only receipt on a returning, previously decoded menu.

No action policy. One record, white background, exact RGB matches only.
"""
from dataclasses import dataclass, replace
import hashlib
from io import BytesIO

from PIL import ImageChops, ImageDraw
if __package__:
    from .reflexloop_checklist import _need
else:
    from reflexloop_checklist import _need


def _runs(image):
    lines=ImageChops.invert(image).getprojection()[1]
    edges=[i for i,(a,b) in enumerate(zip([0]+lines,lines+[0])) if a!=b]
    return list(zip(edges[::2],edges[1::2]))


def _strip(image, top, bottom):
    return image.crop((0,top,image.width,bottom))


def _key(image):
    return image.size,hashlib.sha256(image.tobytes()).digest()


@dataclass(frozen=True)
class Receipt:
    png: bytes
    origin: tuple
    size: tuple
    heading: list
    buttons: list
    area: object
    right: int


class ReturningMenu:
    """Learn heading and button strips from the first complete OCR result.

    White separator rows are required between groups. The first row of
    buttons marks the bottom of a reserved strip for growing receipts.
    """
    def __init__(self, rgb, bands, runs):
        self.size=rgb.size
        self.top=runs[0][1]+5
        self.bottom=runs[1][0]-5
        self.heading=bands[0]
        self.header_key=_key(_strip(rgb,0,self.top))
        self.area=_strip(rgb,self.top,self.bottom)
        self.right=0
        self.buttons={}
        self.receipts=[[],[]]
        for row,(start,end) in zip(bands[1:],runs[1:],strict=True):
            self.buttons[row[0].text]=(_key(_strip(rgb,start,end)),row[0],start)

    @classmethod
    def learn(cls,rgb,bands):
        if len(bands)<3 or any(len(row)!=1 for row in bands[1:]):
            return None
        runs=_runs(rgb)
        if len(runs)!=len(bands) or runs[1][0]-runs[0][1]<40:
            return None
        if any(not a<=w.center[1]<b for row,(a,b) in zip(bands,runs) for w in row):
            return None
        if any(c-b<8 for (_,b),(c,_) in zip(runs,runs[1:])):
            return None
        keys=[_key(_strip(rgb,a,b)) for a,b in runs[1:]]
        if len(set(keys))!=len(keys):
            return None
        return cls(rgb,bands,runs)

    def locate(self,rgb,available):
        """Check the whole image before isolating the one new receipt."""
        _need(rgb.size==self.size and _key(_strip(rgb,0,self.top))==self.header_key,"menu-heading-changed")
        bottom=_strip(rgb,self.bottom,rgb.height)
        runs=_runs(bottom)
        _need(len(runs)==len(available),"menu-layout-changed")
        buttons=[]
        for label,(a,b) in zip(available,runs,strict=True):
            _need(label in self.buttons and a>=4,"menu-layout-changed")
            key,word,old=self.buttons[label]
            _need(_key(_strip(bottom,a,b))==key,"menu-button-changed")
            buttons.append([replace(word,y=word.y+self.bottom+a-old)])
        area=_strip(rgb,self.top,self.bottom)
        bounds=ImageChops.difference(self.area,area).getbbox()
        _need(bounds is not None,"missing-receipt")
        left,y,right,end=bounds
        _need(left>=self.right+4 and y>=4 and end<=area.height-4 and right<=area.width-4,
              "receipt-region-changed")
        x0=max(self.right,left-20)
        x1=min(area.width,right+20)
        crop=area.crop((x0,0,x1,area.height))
        _need(len(_runs(crop))==2,"unexpected-receipt")
        buf=BytesIO()
        crop.save(buf,"PNG",compress_level=1)
        return Receipt(buf.getvalue(),(x0,self.top),crop.size,self.heading,buttons,area,right)

    def assemble(self,part,lines):
        _need(len(lines)==2 and all(len(row)==1 for row in lines),"unexpected-receipt")
        x,y=part.origin
        receipts=[]
        tile=part.area.crop((x,0,x+part.size[0],part.size[1]))
        unclaimed=ImageChops.invert(tile)
        draw=ImageDraw.Draw(unclaimed)
        for history,row,(a,b) in zip(self.receipts,lines,_runs(tile),strict=True):
            w=row[0]
            pad=max(2,w.height//4)
            _need(a<=w.center[1]<b,"unexpected-receipt")
            draw.rectangle((w.x-pad,a,w.x+w.width+pad,b-1),fill=(0,0,0))
            receipts.append([*history,replace(w,x=w.x+x,y=w.y+y)])
        _need(unclaimed.getbbox() is None,"unexpected-receipt")
        return [part.heading,*receipts,*part.buttons]

    def accept(self,part,bands):
        self.area=part.area
        self.right=part.right
        self.receipts=bands[1:3]
