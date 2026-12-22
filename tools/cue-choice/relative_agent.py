"""Offline selection-dependent walkthrough. The script only reads the active page."""
import argparse
import asyncio
from contextlib import AsyncExitStack
import json
import tempfile
from playwright.async_api import async_playwright
from reflexloop_draft import DraftSession

ROUTE = "https://queue.test/teams/blue/records/{id}/preview"
TITLE = "Preview queue"
NEXT = "Preview the next eligible entry after the current selection"
BACK = "Preview the previous eligible entry before the current selection"
# Values are intentionally out of order. Tuple positions are zero-based.
A = ([90, 50, 10, 20, 80, 60], [1, 0, 1, 1, 0, 1])
B = ([15, 40, 30, 20, 50], [1, 0, 1, 0, 1])
C = ([20, 50, 60, 10, 30, 40], [0, 1, 1, 1, 0, 1])
D = ([29, 32, 1, 24, 3], [1, 1, 0, 1, 1])
# Expected targets are held by the scorer, never supplied to the agent.
CASES = [
    ("A", A, 0, NEXT, 2), ("A", A, 2, NEXT, 3),
    ("B", B, 1, NEXT, 2), ("C", C, 3, NEXT, 5),
    ("D", D, 0, NEXT, 1), ("D", D, 1, NEXT, 3),
    ("D", D, 3, BACK, 1), ("D", D, 3, NEXT, 4),
]


def document(tag, table, start):
    scores, eligible = table
    body = "".join(
        f'<tr><th scope="row">{tag}-{i+1}</th><td>{score}</td><td>{str(bool(flag)).lower()}</td>'
        f'<td><input type="radio" name="preview" {"checked" if start==i else ""}></td></tr>'
        for i, (score, flag) in enumerate(zip(scores, eligible, strict=True)))
    return (
        '<!doctype html><style>table{font:18px Arial}th,td,caption{padding:9px}</style>'
        f'<table><caption>{TITLE}</caption><thead><tr><th>Entry</th><th>Score</th>'
        f'<th>Eligible</th><th>Preview</th></tr></thead><tbody>{body}</tbody></table>')


async def render(page, tag, table, start, *, record_id=None):
    html = document(tag, table, start)
    if record_id is None:
        await page.set_content(html)
    else:
        url = ROUTE.replace("{id}", record_id)

        async def serve(route):
            if route.request.url == url and route.request.is_navigation_request():
                await route.fulfill(status=200, content_type="text/html", body=html)
            else:
                await route.abort()

        await page.route("**/*", serve)
        await page.goto(url)
    await page.evaluate("""() => {
      window.audit = [];
      document.addEventListener('click', e=>window.audit.push(e.isTrusted), true);
      return new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
    }""")


async def existing_step(page, instruction, on):
    if not on or instruction not in (NEXT, BACK):
        raise ValueError("unsupported instruction")
    rows = await page.locator("tbody tr").all()
    current = await page.locator("tbody input").evaluate_all("xs=>xs.findIndex(x=>x.checked)")
    if current < 0:
        raise ValueError("missing selection")
    order = range(current+1, len(rows)) if instruction == NEXT else range(current-1, -1, -1)
    for i in order:
        if await rows[i].locator("td").nth(1).inner_text() == "true":
            await rows[i].get_by_role("radio").check()
            return
    raise ValueError("no eligible entry")


async def practice(reuse=True, restart=False, *, records_mode=False, exact=False):
    if exact and not records_mode:
        raise ValueError("--exact requires --records")
    grouped = records_mode and not exact
    records = []
    with tempfile.TemporaryDirectory(prefix="rl-relative-") as directory:
        storage = dict(directory=directory, domain="relative-demo", retain_evidence=True) if restart else None
        async with async_playwright() as pw, AsyncExitStack() as stack:
            browser = await pw.chromium.launch(headless=True, args=["--disable-background-networking"])
            stack.push_async_callback(browser.close)
            context = await browser.new_context(offline=True, service_workers="block")
            page = None
            steps = 0

            async def step(instruction, on):
                nonlocal steps
                steps += 1
                await existing_step(page, instruction, on)

            async def allowed(task, goal, mapping):
                # Only a policy check. Does not calculate the next or previous row.
                if grouped and mapping["recordId"] != pending:
                    return False
                return (mapping["radioGroup"] == "preview" and goal["on"]
                        and task["previousSelection"] == mapping["previousSelection"] != goal["text"]
                        and any(r["text"] == goal["text"] and r["values"]["Eligible"] for r in task["rows"]))

            def worker():
                return DraftSession(scope="queue-v1", authority=lambda: "private-demo",
                                    reversible_draft=True, agent_owns_input=True,
                                    radio_group="preview", relative_choice=True, agent_step=step,
                                    record_route=ROUTE if grouped else None,
                                    verify_observed=allowed, approve=allowed, storage=storage)

            shared = None if restart else await stack.enter_async_context(worker())
            for i, (tag, table, start, instruction, expected) in enumerate(CASES, 1):
                async with AsyncExitStack() as single:
                    page = await context.new_page()
                    single.push_async_callback(page.close)
                    pending = str(8100 + i) if records_mode else None
                    await render(page, tag, table, start, record_id=pending)
                    session = shared or await single.enter_async_context(worker())
                    before = steps
                    r = await session.run(page, caption=TITLE, instruction=instruction, on=True,
                                          record_id=pending if grouped else None, reuse_choice=reuse)
                    states = await page.locator("tbody input").evaluate_all("xs=>xs.map(x=>x.checked)")
                    events = await page.evaluate("window.audit")
                    external = r.get("executor") == "agent"
                    if (r["status"] != "changed" or not r["choice"]["accepted"] or
                            states != [j == expected for j in range(len(table[0]))] or
                            events != [external] or steps-before != int(external)):
                        raise RuntimeError(f"step {i} requires review: {r}")
                    c = r["choice"]
                    records.append(dict(step=i, table=tag, scores=table[0], eligible=table[1],
                                        start=start+1, selected=states.index(True)+1, instruction=instruction,
                                        executor=r["executor"], trustedClicks=events, contrast=c["contrast"],
                                        candidates=c["candidates"], stage=c["stage"], shadows=c["shadows"],
                                        rule=c.get("rule"),
                                        **(dict(record=pending, memory=r["memory"]) if records_mode else {})))
    return dict(teacher="offline Playwright script", modelCalls=0, restartWorker=restart,
                reuse=reuse, agentSteps=steps, records=records,
                **(dict(addressMode="route" if grouped else "exact") if records_mode else {}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--direct", action="store_true")
    parser.add_argument("--restart", action="store_true")
    parser.add_argument("--trace", action="store_true")
    parser.add_argument("--records", action="store_true", help="navigate eight offline record URLs")
    parser.add_argument("--exact", action="store_true", help="keep separate memories for different URLs")
    args = parser.parse_args()
    data = asyncio.run(practice(not args.direct, args.restart, records_mode=args.records, exact=args.exact))
    if args.trace:
        print(json.dumps(data, indent=2))
    else:
        print("Offline script | rows counted from 1 | no model calls")
        for r in data["records"]:
            print(r["step"], *([r["record"], r["memory"]] if args.records else []), r["table"], r["start"], "->", r["selected"],
                  r["executor"], r["candidates"], r["stage"], "contrast", r["contrast"])
