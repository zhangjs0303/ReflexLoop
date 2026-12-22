"""Offline, three-table Chromium walkthrough. Never submits or calls a model."""
import argparse
import asyncio
import json
from playwright.async_api import async_playwright
from draft_practice import CASES, allow
from reflexloop_routine import DraftRoutine

ROUTE = "https://console.test/team/blue/tickets/{id}/draft"
GOAL = "Preview a delivery quote"
STEPS = {"Carrier": ("Choose the highest eligible Carrier score", True),
         "Packaging": ("Choose the lowest eligible Packaging score", True),
         "Route": ("Choose the highest eligible Route score", True)}
# Only the example planner and independent scorer know the expected order.
ORDER = ("Route", "Carrier", "Packaging")
INPUTS = [0, 1, 2, 3, 4, 6]


def fields(ticket, caption):
    scores, eligible, _, _ = CASES[INPUTS[ticket]]
    # Change the positions and score scales across tables.
    k = list(STEPS).index(caption)
    rows = [(f"{caption}-{ticket+1}-{i+1}", (20-score if caption == "Packaging" else score)+10*k,
             bool(allowed)) for i, (score, allowed) in enumerate(zip(scores, eligible, strict=True))]
    return rows[k:]+rows[:k]


def html(ticket):
    parts = ['<!doctype html><style>body{display:flex;gap:22px}table{font:16px Arial}'
             'caption,td,th{padding:6px;text-align:left}</style>']
    for caption in STEPS:
        parts.append(f'<table><caption>{caption}</caption><thead><tr><th>Option</th><th>Score</th>'
                     '<th>Eligible</th><th>Preview</th></tr></thead><tbody>')
        for label, score, allowed in fields(ticket, caption):
            parts.append(f'<tr><td>{label}</td><td>{score}</td><td>{str(allowed).lower()}</td>'
                         '<td><input type="checkbox"></td></tr>')
        parts.append('</tbody></table>')
    return ''.join(parts)


async def render(context, index):
    page = await context.new_page()
    key = str(6001+index)
    url = ROUTE.replace("{id}", key)

    async def respond(route):
        if route.request.url == url and route.request.is_navigation_request():
            await route.fulfill(content_type="text/html", body=html(index))
        else:
            await route.abort()

    await page.route("**/*", respond)
    await page.goto(url)
    await page.evaluate("""() => {
      window.audit=[];
      document.addEventListener("click", e=>{
        const t=e.target.closest("table");
        window.audit.push([t.caption.innerText,e.target.closest("tr").cells[0].innerText,e.isTrusted]);
      },true);
      return new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())));
    }""")
    return page, key


async def click(page, instruction, on):
    name = next(k for k, (goal, _) in STEPS.items() if goal == instruction)
    rows = await page.get_by_role("table", name=name, exact=True).locator("tbody tr").all()
    matches = []
    for row in rows:
        _, score, eligible, _ = await row.locator("td").all_inner_texts()
        if eligible == "true":
            matches.append((int(score), row))
    pick = min if "lowest" in instruction else max
    await pick(matches, key=lambda x: x[0])[1].get_by_role("checkbox").set_checked(on)


async def practice(reuse=True, interrupt=False, incremental=False):
    trace, plans, calls = [], 0, 0
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True, args=["--disable-background-networking"])
        try:
            context = await browser.new_context(offline=True, service_workers="block")

            async def plan(goal, captions):
                nonlocal plans
                plans += 1
                return ORDER

            async def next_step(goal, done, available):
                nonlocal plans
                plans += 1
                # The planner sees only the current prefix. No list of
                # future actions is sent to the learner.
                return ORDER[len(done)]

            async def step(instruction, on):
                nonlocal calls
                calls += 1
                await click(page, instruction, on)

            async def permit(order, index, record):
                if interrupt and ticket == 5 and index == 1:
                    # Simulate an edit to a later table during the second grant.
                    await page.get_by_role("table", name="Packaging").locator("tbody td").nth(1).evaluate(
                        "el=>el.textContent='789'")
                return record == key and order[index] in STEPS

            async def complete(order, record):
                counts = await page.locator("table").evaluate_all(
                    "ts=>ts.map(t=>t.querySelectorAll('input:checked').length)")
                return record == key and counts == [1, 1, 1]

            planner = dict(next_step=next_step) if incremental else dict(plan=plan)
            async with DraftRoutine(goal=GOAL, steps=STEPS, **planner, permit_step=permit,
                                    verify_complete=complete, scope="quotes", record_route=ROUTE,
                                    authority=lambda: "demo", reversible_draft=True, agent_owns_input=True,
                                    agent_step=step, verify_observed=allow, approve=allow) as agent:
                for ticket in range(len(INPUTS)):
                    page, key = await render(context, ticket)
                    try:
                        before = plans, calls
                        r = await agent.run(page, record_id=key, reuse=reuse)
                        audit = await page.evaluate("window.audit")
                        checked = await page.locator("input:checked").evaluate_all(
                            "xs=>xs.map(x=>x.closest('tr').cells[0].innerText)")
                        cut = interrupt and ticket == 5
                        prefix = ORDER[:1] if cut else ORDER
                        wanted = []
                        for title in prefix:
                            source = CASES[INPUTS[ticket]][3]
                            wanted.append(f"{title}-{ticket+1}-{source+1}")
                        trusted = [s["source"] == "agent" for s in r["steps"] if s["dispatched"]]
                        planned = 0 if r["order_source"] == "local" else (len(r["steps"]) if incremental else 1)
                        if not (r["status"] == ("inspect" if cut else "done") and
                                r["completed"] == list(prefix) and sorted(checked) == sorted(wanted)
                                and audit == [list(e) for e in zip(prefix, wanted, trusted, strict=True)]
                                and calls-before[1] == sum(trusted) and plans-before[0] == planned):
                            raise RuntimeError(f"ticket {ticket+1}: {r} {audit}")
                        trace.append(dict(record=key, plans=plans-before[0], agentSteps=calls-before[1],
                                          inputs={c: fields(ticket, c) for c in STEPS},
                                          events=audit, checked=checked, **r))
                    finally:
                        await page.close()
        finally:
            await browser.close()
    return dict(teacher="offline Playwright script", modelCalls=0, reuse=reuse,
                incremental=incremental, interrupted=interrupt, plans=plans, agentSteps=calls, records=trace)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--direct", action="store_true")
    parser.add_argument("--interrupt", action="store_true")
    parser.add_argument("--stepwise", action="store_true", help="ask for one table at a time")
    parser.add_argument("--trace", action="store_true")
    args = parser.parse_args()
    data = asyncio.run(practice(not args.direct, args.interrupt, args.stepwise))
    if args.trace:
        print(json.dumps(data, indent=2))
    else:
        print("Offline Chromium | no model calls")
        for r in data["records"]:
            print(r["record"], r["status"], "order", r["order_source"],
                  "steps", *(s["source"] for s in r["steps"] if s["dispatched"]),
                  r["reason"] or "")
        print("Planner calls", data["plans"], "agent clicks", data["agentSteps"])
