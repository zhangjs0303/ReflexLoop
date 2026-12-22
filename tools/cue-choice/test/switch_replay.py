"""Offline walkthrough of the recorded ten-step regression on macOS."""
import argparse
import asyncio
import json
import sys
from test_switch_bridge import Host, data, images
from reflexloop_switch import PanelReservation


async def replay(early, trace, locked):
    host = Host()
    host.recognize = None
    if not trace:
        print("Recorded PNGs | Apple Vision | scripted teacher | simulated clicks")
        print("step   goal          route    outcome    OCR   reads  click  overlap_ms   wall_ms  watch")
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
                return goal

            try:
                out = await session.run_planned(decide, revision=lambda: i,
                                                allow_local=True, early_layout=early)
            finally:
                if hold is not None:
                    hold.revoke()
                    hold = None
            reads = host.reads - before
            ok = (out["status"] == step["status"] and out.get("route") == step["route"]
                  and out["dispatched"] == bool(step["click"]) and host.png == images[step["after"]]
                  and reads == step["teacherReads"] and out.get("reason") == step.get("reason"))
            if trace:
                print(json.dumps(dict(step=i+1, panel=step["surface"], goal=goal, result=out,
                                      scriptedReads=reads, earlyLayout=early, locked=locked, matched=ok)))
            else:
                label = goal["text"] + (" on" if goal["on"] else " off")
                print(f'{i+1:>2} {step["surface"]:>3} {label:<13} {out.get("route", "-"):<8} '
                      f'{out["status"]:<10} {out.get("macOCR", {}).get("completed", "-"):>3} '
                      f'{reads:>7} {int(out["dispatched"]):>6} '
                      f'{out.get("timing", {}).get("layoutOverlapMs", 0):>11.1f} {out["wallMs"]:>9.1f}  '
                      f'{out.get("watch", {}).get("mode", "-")}')
                if out.get("reason"):
                    print("      " + out["reason"])
            if not ok:
                raise SystemExit("Unexpected result. Replay stopped without retry.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--trace", action="store_true", help="JSON lines")
    parser.add_argument("--early", action="store_true", help="allow local OCR during stabilization")
    parser.add_argument("--locked-returns", action="store_true", help="reserve the isolated replay panel")
    args = parser.parse_args()
    if sys.platform != "darwin":
        parser.error("Apple Vision requires macOS and the Swift command line tools.")
    asyncio.run(replay(args.early, args.trace, args.locked_returns))
