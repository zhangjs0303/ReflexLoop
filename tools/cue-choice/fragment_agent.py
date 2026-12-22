"""Offline browser regression. The fixture script knows the order. The learner does not."""
import argparse
import asyncio
import json
from pathlib import Path
import tempfile

from playwright.async_api import async_playwright
from journey_agent import ROOT, allow, fields, open_ticket
from pointer_agent import fixture_point
from reflexloop_routine import DraftRoutine

NAMES = ("Items", "Address", "Route", "Carrier", "Packaging", "Insurance", "Pickup")
PAGES = {name: ("tab"+str(i), None) for i, name in enumerate(sorted(NAMES))}
STEPS = {name: ("Choose the " + ("lowest" if name == "Packaging" else "highest")
                + " eligible " + name + " score", True) for name in sorted(NAMES)}


def sections(i):
    first, middle, last = NAMES[:2], NAMES[2:5], NAMES[5:]
    return (first[::-1] if i % 2 else first) + middle + (last[::-1] if i in (1, 2, 5) else last)


def data(i, title):
    source = title if title in ("Packaging", "Carrier") else "Route"
    return [(name.replace(source, title), n + 10*NAMES.index(title), flag)
            for name, n, flag in fields(i, source)]


def expected(i, title):
    eligible = [r for r in data(i, title) if r[2]]
    return (min if title == "Packaging" else max)(eligible, key=lambda x: x[1])[0]


async def series(context, fragments, *, directory=None, deny=False, capture=None, handoff=False):
    records = []

    async def propose(image, prompt):
        # Test double. The teacher alone can see the fixture schedule.
        if prompt.startswith("Choose the next draft page"):
            name = sections(i)[sum(e[0] == "select" for e in events)]
            asked.append(["link", name])
            return await fixture_point(page.locator("nav"), page.get_by_role("link", name=name, exact=True))
        name = next(k for k, (instruction, _) in STEPS.items() if instruction in prompt)
        asked.append(["row", name])
        table = page.get_by_role("table", name=name)
        row = table.get_by_role("row").filter(has_text=expected(i, name))
        return await fixture_point(table, row.get_by_role("checkbox"))

    async def navigate(done, title, record, proposal):
        root = ROOT.replace("{id}", key)
        grants.append(title)
        if deny and i == 4 and title == "Carrier":
            return False
        if capture and i == 4 and len(done) in (2, 3, 4, 5):
            await page.screenshot(path=capture/f"{int(fragments)}-{len(done)}.png",
                                  caret="initial", scale="css",
                                  clip={"x":0, "y":0, "width":1100, "height":450})
        return record == key and (proposal["url"] == root if title is None else
            title in STEPS and title not in done and proposal["url"].startswith(root+"/"))

    async def permit(prefix, index, record):
        return record == key and prefix[index] in STEPS

    async def complete(order, record):
        return record == key and await page.locator("aside output").count() == len(STEPS)

    def session():
        config = None if directory is None else dict(directory=directory, domain="offline-sections-v1",
                                                     retain_schema=True, retain_evidence=True)
        return DraftRoutine(
            goal="Prepare a delivery quote", steps=STEPS, record_route=ROOT, scope="offline-sections",
            authority=lambda: "demo", reversible_draft=True, discover_pages=True,
            navigate_from_image=True, allow_screenshots=True, decide_from_image=propose,
            approve=allow, permit_navigation=navigate, permit_step=permit, verify_complete=complete,
            learn_fragments=fragments, routine_storage=config)

    async def ticket(runner, i):
        nonlocal page, key, events, asked, grants
        page, key, requests, events = await open_ticket(context, i, opaque=True, pages=PAGES, data=data)
        asked, grants = [], []
        try:
            result = await runner.run(page, record_id=key, reuse=True, within_ms=30000)
            records.append(dict(record=key, asked=asked, events=events, grants=grants,
                                requests=requests, **result))
            if result["status"] != "done":
                if deny and i == 4 and result["reason"] == "navigation-denied":
                    return False
                raise RuntimeError((key, result, events))
            expected_events = []
            for name in sections(i):
                expected_events.extend([["page",name], ["select",name,expected(i,name),False]])
            expected_events.append(["page","Review quote"])
            if (events != expected_events or grants != [*sections(i), None]
                    or result["witnessed"] != list(sections(i))):
                raise RuntimeError(("workflow mismatch", key, records[-1]))
            return True
        finally:
            await page.close()

    page = key = events = asked = grants = None
    if handoff and (directory or not fragments or deny):
        raise ValueError("handoff requires a live source")
    if directory is None:
        async with session() as runner:
            for i in range(4 if handoff else 6):
                if not await ticket(runner, i):
                    break
            if handoff:
                return records, await runner.take_checklist()
    else:
        for i in range(6):
            async with session() as runner:
                if not await ticket(runner, i):
                    break
    return records


async def practice(*, restart=False, capture=None):
    if capture is not None:
        capture.mkdir(exist_ok=False)
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True)
        try:
            result = dict(teacher="offline scripted pixel oracle", modelCalls=0, restart=restart)
            for mode in ("whole", "fragments"):
                context = await browser.new_context(offline=True, service_workers="block")
                with tempfile.TemporaryDirectory() as d:
                    result[mode] = await series(context, mode == "fragments",
                                                directory=d if restart else None, capture=capture)
                await context.close()
        finally:
            await browser.close()
    for a, b in zip(result["whole"], result["fragments"], strict=True):
        if any(a[k] != b[k] for k in ("events", "requests", "grants", "witnessed", "steps")):
            raise RuntimeError("paired actions differ")
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--restart", action="store_true", help="new routine and Node child per ticket")
    parser.add_argument("--trace", action="store_true")
    parser.add_argument("--capture", type=Path)
    args = parser.parse_args()
    result = asyncio.run(practice(restart=args.restart, capture=args.capture))
    if args.trace:
        print(json.dumps(result, indent=2))
    else:
        print("Scripted teacher, zero live model calls. Paired browser events matched.")
        for a,b in zip(result["whole"], result["fragments"], strict=True):
            print(a["record"], "teacher requests", len(a["asked"]), "->", len(b["asked"]),
                  "local links", [d["title"] for d in b["fragments"] if d["local"]])
