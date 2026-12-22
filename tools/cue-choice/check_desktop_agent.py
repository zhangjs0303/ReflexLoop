"""Offline test double for a screenshot agent. No model, browser or network.

The agent parses the delivered PNG independently. It has no answer list,
record counter, known section names, expected row IDs or access to the host.
Its two rules are specific to this example's visible instructions.
"""
import argparse
import asyncio
from io import BytesIO
import json
from pathlib import Path
import tempfile

from PIL import Image
if __package__:
    from .checklist_fixture import build_ocr
    from .desktop_practice import practice_with_target
    from .reflexloop_checklist import _Stop
    from .reflexloop_pixels import VisionWorker, _bands, _button
    from .reflexloop_pixel_harness import ScreenshotTarget
else:
    from checklist_fixture import build_ocr
    from desktop_practice import practice_with_target
    from reflexloop_checklist import _Stop
    from reflexloop_pixels import VisionWorker, _bands, _button
    from reflexloop_pixel_harness import ScreenshotTarget


class OfflineReader:
    def __init__(self, recognize):
        self.recognize = recognize

    async def __call__(self, png, instruction):
        frame = await self.recognize(png)
        with Image.open(BytesIO(png)) as raw:
            image = raw.convert("L")
        lines = _bands(frame, image.size, heading_image=image)
        buttons = []
        for row in lines:
            try:
                _button(image, row[0])
            except _Stop:
                continue
            buttons.append(row)
        if not buttons:
            return None
        if "Any section order is valid." in instruction:
            return buttons[0][0].text if all(len(row)==1 for row in buttons) else None
        headers = [[w.text for w in row] for row in lines if {w.text for w in row}=={"Score","Eligible"}]
        if len(headers)!=1 or len(headers[0])!=2:
            return None
        pool = []
        for row in buttons:
            if len(row)!=3:
                return None
            cells = dict(zip(headers[0],(w.text for w in row[1:]),strict=True))
            if cells["Eligible"] not in ("true","false") or not cells["Score"].isdecimal():
                return None
            if cells["Eligible"]=="true":
                pool.append((int(cells["Score"]),row[0].text))
        if not pool or (" highest " in instruction)==(" lowest " in instruction):
            return None
        score = (max if " highest " in instruction else min)(v for v,_ in pool)
        matches = [label for value,label in pool if value==score]
        return matches[0] if len(matches)==1 else None


async def check(*, direct=False, count=6, capture_dir=None):
    async def local_only(png, instruction):
        return True

    with tempfile.TemporaryDirectory() as tmp:
        ocr = await build_ocr(Path(tmp))
        worker = VisionWorker(ocr, english=True)
        try:
            target = ScreenshotTarget(max_calls=14*count, decide=OfflineReader(worker),
                                      authorize_image=local_only, allow_screenshots=True)
            result = await practice_with_target(target, direct=direct, count=count,
                                                incremental=True, compare=True, capture_dir=capture_dir)
        finally:
            await worker.close()
    return dict(**result, teacher="offline OCR script", modelCalls=0)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--direct",action="store_true")
    parser.add_argument("--trace",action="store_true")
    parser.add_argument("--capture",type=Path)
    args=parser.parse_args()
    result=asyncio.run(check(direct=args.direct,capture_dir=args.capture))
    if args.trace:
        print(json.dumps(result,indent=2))
    else:
        print(result["teacher"]," / ",result["mode"]," / zero model calls")
        for r in result["records"]:
            print(r["record"],r["status"],r["reason"] or "-",r["grants"],"agent decisions,",
                  sum(e["source"]=="local" for e in r["events"]),"local decisions")
    if not result["passed"]:
        raise SystemExit("offline check failed")
