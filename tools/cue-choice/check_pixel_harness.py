"""Offline AppKit preflight. Always refuse upload and all input."""
import argparse
import asyncio
import base64
import json
from pathlib import Path
import tempfile

from checklist_fixture import Preview, STEPS, draft, build
from reflexloop_draft import DeepSeekTarget, check_deepseek
from reflexloop_pixels import PixelChecklist, VisionWorker
from reflexloop_pixel_harness import run_pixels


async def check():
    profile = await check_deepseek()
    seen, actions = [], []
    record = "Desktop-6"

    async def refuse(png, goal):
        seen.append([int.from_bytes(png[16:20], "big"), int.from_bytes(png[20:24], "big")])
        return False

    async def deny(*args):
        actions.append("unexpected")
        return False

    async def authorize(key, goal, spec):
        return key == record and goal == "Prepare a delivery quote" and dict(spec) == STEPS

    async def capture():
        frame = await host.request("image")
        return frame["revision"], base64.b64decode(frame["png"], validate=True)

    target = DeepSeekTarget(max_calls=1, authorize_upload=refuse, allow_upload=True)
    with tempfile.TemporaryDirectory() as temp:
        app, ocr = await build(Path(temp))
        process = await asyncio.create_subprocess_exec(str(app), "--pixels",
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, limit=12*1024**2)
        host = Preview(process)
        first, second = VisionWorker(ocr, english=True), VisionWorker(ocr)
        try:
            if await host.request("load", record=record, sections=draft(5)) != {"ok":True}:
                raise RuntimeError("preview unavailable")
            surface = PixelChecklist(record=record, overview="Preview", capture=capture,
                                     tap=deny, recognize=first, retry=second)
            r = await run_pixels(surface, target=target, record=record, goal="Prepare a delivery quote",
                                 steps=STEPS, authority=lambda:"fixture", authorize=authorize,
                                 permit=deny, verify=deny, within_ms=30000)
            frames = (await host.request("finish"))["frames"]
            if (r["reason"] != "harness-denied" or r["status"] != "handoff"
                    or len(seen) != 1 or target.grants or actions or r["events"]
                    or len(frames) != 1 or frames[0]["done"]):
                raise RuntimeError("preflight failed: "+str(r["reason"]))
        finally:
            process.stdin.close()
            await first.close()
            await second.close()
            await asyncio.wait_for(process.wait(),5)
    return dict(profile=profile, denied=seen, grants=target.grants, taps=len(actions),
                sealedStates=len(frames), outcome=r["harness"][0]["outcome"])


async def practice_preflight():
    """Use the normal cold-start route, but refuse the first outgoing PNG."""
    from desktop_practice import practice_with_target
    profile=await check_deepseek()
    seen=[]

    async def refuse(png, instruction):
        seen.append((int.from_bytes(png[16:20],"big"),int.from_bytes(png[20:24],"big")))
        return False

    target=DeepSeekTarget(max_calls=1,authorize_upload=refuse,allow_upload=True)
    batch=await practice_with_target(target,count=1,incremental=True,compare=True,within_ms=30000)
    row=batch["records"][0]
    if (row["status"]!="handoff" or row["reason"]!="harness-denied" or len(seen)!=1
            or target.grants or row["events"] or row["inputs"] or row["taps"]
            or row["practice"]["records"] or len(row["frames"])!=1):
        raise RuntimeError("cold-start preflight failed: "+str(row["reason"]))
    return dict(profile=profile,denied=seen,grants=target.grants,taps=len(row["taps"]),
                learned=row["practice"]["records"],sealedStates=len(row["frames"]),
                outcome=row["harness"][0]["outcome"])


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--practice",action="store_true")
    args=parser.parse_args()
    print(json.dumps(asyncio.run(practice_preflight() if args.practice else check()), indent=2))
