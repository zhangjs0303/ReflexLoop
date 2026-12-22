"""Offline demo data and private AppKit transport, independent of Playwright."""
import asyncio
import base64
import json
from pathlib import Path
import subprocess

NAMES = ("Items", "Address", "Route", "Carrier", "Packaging", "Insurance", "Pickup")
STEPS = {name: ("Choose the " + ("lowest" if name == "Packaging" else "highest")
                + " eligible " + name + " score", True) for name in sorted(NAMES)}


def sections(i):
    first, middle, last = NAMES[:2], NAMES[2:5], NAMES[5:]
    return (first[::-1] if i % 2 else first) + middle + (last[::-1] if i in (1, 2, 5) else last)


HIGHEST = "Preview the highest score among eligible items"
LOWEST = "Preview the lowest score among eligible items"
# Reuse the filtered-maximum regression and add a goal reversal and return.
CASES = [
    ([9, 6, 4, 3], [0, 1, 1, 0], HIGHEST, 1),
    ([3, 2, 8, 4], [1, 0, 0, 1], HIGHEST, 3),
    ([6, 8, 4, 7], [1, 0, 1, 0], HIGHEST, 0),
    ([1, 3, 4, 7], [0, 1, 1, 0], HIGHEST, 2),
    ([10, 5, 7, 8], [0, 1, 0, 1], HIGHEST, 3),
    ([10, 5, 7, 8], [0, 1, 0, 1], LOWEST, 1),
    ([11, 9, 8], [0, 1, 1], HIGHEST, 1),
]


class Preview:
    """Single-owner pipe to the bundled private NSView. Never connect to external apps."""
    def __init__(self, process):
        self._p = process
        self._busy = self._closed = False

    async def request(self, op, **args):
        if self._busy or self._closed:
            raise RuntimeError("preview unavailable")
        self._busy = True
        try:
            self._p.stdin.write((json.dumps(dict(op=op, **args))+"\n").encode())
            await self._p.stdin.drain()
            return json.loads(await asyncio.wait_for(self._p.stdout.readline(), 5))
        except BaseException:
            self._closed = True
            raise
        finally:
            self._busy = False

    async def read(self):
        return await self.request("read")

    async def press(self, revision, kind, name, deadline):
        response = await self.request("press", revision=revision, kind=kind, title=name, deadline=deadline)
        return response == {"ok": True}

    async def image(self, path):
        result = await self.request("image")
        path.write_bytes(base64.b64decode(result["png"], validate=True))


class PreviewCapture:
    """Single-owner capture. Always request a fresh render, even for a cache hit."""
    def __init__(self,host,*,compare=False):
        self.host=host
        self.compare=compare
        self._rev=self._png=None
        self.hits=self.payload=0

    async def __call__(self):
        if self.compare:
            frame=await self.host.request("compareImage",revision=self._rev)
        else:
            frame=await self.host.request("image")
        rev=frame.get("revision")
        if type(rev) is not int or rev<0:
            raise RuntimeError("invalid capture")
        if (self.compare and self._rev==rev and frame.get("unchanged") is True
                and set(frame)=={"revision","unchanged"}):
            self.hits+=1
            return rev,self._png
        if set(frame)!={"revision","png"}:
            raise RuntimeError("unexpected native state")
        png=base64.b64decode(frame["png"],validate=True)
        self.payload+=len(png)
        if self.compare:
            self._rev,self._png=rev,png
        return rev,png


def draft(i, tie=False):
    # Different field order, labels, slot order and data. The preview does not
    # receive the teacher's itinerary, rule or expected selection.
    result = []
    order = NAMES[::-1] if i==4 else NAMES[3:]+NAMES[:3]
    for j,title in enumerate(order):
        values = [19+j, 3+j, 76+j, 28+j] if i==4 else [35+j, 103+j, 12+j, 88+j]
        if tie and title == "Carrier":
            values[0] = max(values[2:])
        rows = [[f"{title} {i+1}.{k+1}", str(k!=1).lower(), str(value)] for k,value in enumerate(values)]
        offset = (j+i)%4
        columns = ["Eligible","Score"]
        if i==5:
            columns.reverse()
            rows = [[label,score,flag] for label,flag,score in rows]
        result.append(dict(title=title,columns=columns,rows=rows[offset:]+rows[:offset]))
    return result


async def build_ocr(directory):
    ocr=directory/"ocr"
    source=Path(__file__).resolve().parent/"macos"/"local-ocr.swift"
    await asyncio.to_thread(subprocess.run,["/usr/bin/swiftc","-O",str(source),"-o",str(ocr)],check=True)
    return ocr


async def build(directory):
    src=Path(__file__).resolve().parent/"macos"
    app=directory/"app"
    await asyncio.to_thread(subprocess.run,["/usr/bin/swiftc","-parse-as-library",
                            str(src/"ChecklistPreview.swift"),"-o",str(app)],check=True)
    return app,await build_ocr(directory)
