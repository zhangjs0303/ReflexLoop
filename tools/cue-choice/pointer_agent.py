"""Offline adapter check. The fixture computes test pixels from DOM geometry.
There is no vision model or screenshot recognition in the scripted teacher.
"""
import argparse
import asyncio
import json
from math import ceil

from playwright.async_api import async_playwright
from journey_agent import GOAL, STEPS, ROOT, ORDER, open_ticket, fields, allow
from reflexloop_routine import DraftRoutine


async def fixture_point(surface, target):
    """Test oracle only. The adapter never supplies hit boxes to the model."""
    outer = await surface.bounding_box()
    box = await target.bounding_box()
    return {"op": "click", **{
        axis: int(box[axis] + box[size]/2) - ceil(outer[axis])
        for axis, size in (("x", "width"), ("y", "height"))
    }}


async def practice(reuse=True):
    logs = []
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True)
        try:
            context = await browser.new_context(offline=True, service_workers="block")

            async def propose(png, prompt):
                # A controlled tool stub that emits ordinary crop-relative mouse actions.
                if prompt.startswith("Choose the next draft page"):
                    name = ORDER[asked.count("link")]
                    asked.append("link")
                    return await fixture_point(page.locator("nav"), page.get_by_role("link", name=name, exact=True))
                asked.append("row")
                name = next(k for k, (instruction, _) in STEPS.items() if instruction in prompt)
                table = page.get_by_role("table", name=name)
                rows = await table.locator("tbody tr").all()
                legal = []
                for row in rows:
                    _, score, eligible, _ = await row.locator("td").all_inner_texts()
                    if eligible == "true":
                        legal.append((int(score), row))
                pick = min if "lowest" in prompt else max
                box = pick(legal, key=lambda r: r[0])[1].get_by_role("checkbox")
                return await fixture_point(table, box)

            async def navigate(done, target, record, proposal):
                # Only the isolated, offline fixture authorizes these URLs.
                root = ROOT.replace("{id}", key)
                return key == record and (proposal["url"] == root if target is None
                                          else target in STEPS and target not in done
                                          and proposal["url"].startswith(root+"/"))

            async def permit(prefix, index, record):
                return key == record and prefix[index] in STEPS

            async def complete(order, record):
                return key == record and await page.locator("aside output").count() == len(STEPS)

            async with DraftRoutine(
                goal=GOAL, steps=STEPS, record_route=ROOT, scope="offline-navigation",
                authority=lambda: "demo", reversible_draft=True, discover_pages=True,
                navigate_from_image=True, allow_screenshots=True, decide_from_image=propose,
                approve=allow, permit_navigation=navigate, permit_step=permit, verify_complete=complete,
            ) as routine:
                for i in range(6):
                    page, key, requests, actions = await open_ticket(context, i, opaque=True)
                    asked = []
                    try:
                        r = await routine.run(page, record_id=key, reuse=reuse, within_ms=15000)
                        expected = []
                        for title in ORDER:
                            eligible = [row for row in fields(i, title) if row[2]]
                            pick = min if title == "Packaging" else max
                            label = pick(eligible, key=lambda row: row[1])[0]
                            expected += [["page", title], ["select", title, label, False]]
                        expected.append(["page", "Review quote"])
                        if (r["status"] != "done" or r["witnessed"] != list(ORDER)
                                or actions != expected or len(requests) != 5):
                            raise RuntimeError((key, r, actions))
                        logs.append(dict(record=key, asked=asked, requests=requests, events=actions, **r))
                    finally:
                        await page.close()
        finally:
            await browser.close()
    return dict(teacher="offline DOM pixel oracle", modelCalls=0, reuse=reuse, records=logs)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--direct", action="store_true")
    parser.add_argument("--trace", action="store_true")
    args = parser.parse_args()
    data = asyncio.run(practice(not args.direct))
    if args.trace:
        print(json.dumps(data, indent=2))
    else:
        print("Offline Chromium | scripted test pixels | no model calls")
        for row in data["records"]:
            print(row["record"], row["status"], row["asked"].count("link"), "link proposals",
                  row["asked"].count("row"), "row proposals", len(row["events"]), "actions")
