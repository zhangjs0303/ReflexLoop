"""Offline walkthrough of the recorded ten-step regression on macOS."""
import argparse
import asyncio
import json
import sys
import time
from test_switch_bridge import Host, data, images
from reflexloop_switch import PanelReservation


async def replay(early, trace, locked, observe, arrival_ms, planned):
    host = Host()
    host.recognize = None
    captures = 0
    capture = host.capture

    async def counted():
        nonlocal captures
        captures += 1
        return await capture()

    host.capture = counted
    if not trace:
        print("Recorded PNGs | Apple Vision | scripted teacher | simulated clicks")
        print(f"Simulated wait on navigation: {arrival_ms} ms | pre-observe: {observe} | known revision: {planned}")
        print("step   goal          route    outcome    OCR   reads  click  shots  prior  live   post_ms  total_ms  watch")
    # This single-owner PNG fixture has no timers, unrelated input or network.
    # A production owner must enforce a real freeze before minting evidence.
    hold = None
    async with host.session(pixel_labels=True, mac_ocr="en-US",
                            return_lease=lambda: hold) as session:
        for i, step in enumerate(data["steps"]):
            previous = host.visit
            host.show(i)
            if locked and host.visit != previous:
                hold = PanelReservation(host.visit)
            before = host.reads
            goal = {"text": step["text"], "on": step["on"]}

            async def decide():
                if planned and navigated:
                    await receive()
                return goal

            navigated = host.visit != previous
            start_count = captures
            start = time.monotonic()
            delivered = None

            async def receive():
                nonlocal delivered
                left = arrival_ms / 1000 - (time.monotonic() - start)
                if left > 0:
                    await asyncio.sleep(left)
                delivered = time.monotonic()
                return dict(goal, revision=i)

            try:
                if observe and navigated:
                    out = await session.run_on_arrival(receive, revision=lambda: i,
                                                       allow_local=True, early_layout=early)
                else:
                    if not navigated:
                        delivered = start
                    elif not planned:
                        await receive()
                    out = await session.run_planned(decide, revision=lambda: i,
                                                    allow_local=True, early_layout=early)
            finally:
                if hold is not None:
                    hold.revoke()
                    hold = None
            end = time.monotonic()
            total_ms = (end - start) * 1000
            post_ms = (end - delivered) * 1000 if delivered is not None else None
            shots = captures - start_count
            watch = out.get("watch", {})
            prior = watch.get("earlierSamples", 0)
            live = watch.get("liveSamples", watch.get("samples", 0))
            reads = host.reads - before
            ok = (out["status"] == step["status"] and out.get("route") == step["route"]
                  and out["dispatched"] == bool(step["click"]) and host.png == images[step["after"]]
                  and reads == step["teacherReads"] and out.get("reason") == step.get("reason"))
            if trace:
                print(json.dumps(dict(step=i+1, panel=step["surface"], goal=goal, result=out,
                                      scriptedReads=reads, earlyLayout=early, locked=locked, matched=ok,
                                      observe=observe, knownRevision=planned, simulatedWaitMs=arrival_ms if navigated else 0,
                                      captures=shots, postMs=post_ms, totalMs=total_ms)))
            else:
                label = goal["text"] + (" on" if goal["on"] else " off")
                post = "-" if post_ms is None else f"{post_ms:.1f}"
                print(f'{i+1:>2} {step["surface"]:>3} {label:<13} {out.get("route", "-"):<8} '
                      f'{out["status"]:<10} {out.get("macOCR", {}).get("completed", "-"):>3} '
                      f'{reads:>7} {int(out["dispatched"]):>6} '
                      f'{shots:>6} {prior:>6} {live:>5} {post:>9} {total_ms:>9.1f}  '
                      f'{out.get("watch", {}).get("mode", "-")}')
                if out.get("reason"):
                    print("      " + out["reason"])
            if not ok:
                raise SystemExit("Unexpected result. Replay stopped without retry.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--trace", action="store_true", help="JSON lines")
    parser.add_argument("--early", action="store_true", help="allow local OCR during stabilization")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--planned", action="store_true", help="task revision known on navigation")
    mode.add_argument("--locked-returns", action="store_true", help="reserve the isolated replay panel")
    mode.add_argument("--observe", action="store_true", help="observe during the simulated queue wait")
    parser.add_argument("--arrival-ms", type=int, default=0, help="simulate 0 to 2000 ms on navigation")
    args = parser.parse_args()
    if not 0 <= args.arrival_ms <= 2000:
        parser.error("Use 0–2000 ms.")
    if sys.platform != "darwin":
        parser.error("Apple Vision requires macOS and the Swift command line tools.")
    asyncio.run(replay(args.early, args.trace, args.locked_returns, args.observe, args.arrival_ms, args.planned))
