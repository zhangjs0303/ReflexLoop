"""Preflight a local Harness with synthetic Chromium crops. Always deny upload."""
import asyncio
import json

from playwright.async_api import async_playwright
from journey_agent import GOAL, ROOT, STEPS, open_ticket
from reflexloop_draft import DeepSeekTarget, check_deepseek
from reflexloop_routine import DraftRoutine


async def check():
    profile = await check_deepseek()
    crops = []
    operations = []

    async def refuse_upload(png, goal):
        # No command-line option or setting can change this to a live grant.
        crops.append(dict(kind="link" if goal.startswith("Identify the next") else "row",
                          width=int.from_bytes(png[16:20],"big"), height=int.from_bytes(png[20:24],"big")))
        return False

    async def refuse_input(*args):
        operations.append("unexpected")
        return False

    async def first(*args):
        # The second pass visits a synthetic draft using a local planner.
        return "Route"

    async def one_link(done, title, key, proposal):
        return not done and title == "Route" and proposal["url"] == ROOT.replace("{id}",key)+"/path"

    async def one_step(prefix, index, key):
        return prefix == ("Route",) and index == 0

    target = DeepSeekTarget(max_calls=1, allow_upload=True, authorize_upload=refuse_upload)
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True, args=["--disable-background-networking"])
        try:
            context = await browser.new_context(offline=True, service_workers="block")
            for kind in ("link","row"):
                page, key, requests, events = await open_ticket(context, 0, opaque=True)
                try:
                    menu = kind == "link"
                    async with DraftRoutine(
                        goal=GOAL, steps=STEPS, scope="local-preflight", record_route=ROOT,
                        discover_pages=True, navigate_from_image=menu, next_step=None if menu else first,
                        permit_navigation=refuse_input if menu else one_link, permit_step=one_step,
                        verify_complete=refuse_input, approve=refuse_input,
                        authority=lambda:"fixture", reversible_draft=True,
                        deepseek=target, allow_screenshots=True,
                    ) as runner:
                        r = await runner.run(page, record_id=key)
                    expected = [{"kind":kind,"authorized":False,"outcome":"denied"}]
                    if (r.get("teacher",{}).get("events") != expected or target.grants or operations
                            or len(requests) != (1 if menu else 2)
                            or events != ([] if menu else [["page","Route"]])):
                        raise RuntimeError("preflight failed at " + kind)
                finally:
                    await page.close()
        finally:
            await browser.close()
    if [v["kind"] for v in crops] != ["link","row"]:
        raise RuntimeError("unexpected grant sequence")
    return dict(profile=profile, denied=crops, grants=target.grants, changedRows=0)


if __name__ == "__main__":
    print(json.dumps(asyncio.run(check()), indent=2))
