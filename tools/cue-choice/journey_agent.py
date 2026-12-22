"""Exercise real, offline document transitions with a scripted Playwright teacher."""
import argparse
import asyncio
import json
from playwright.async_api import async_playwright
from reflexloop_routine import DraftRoutine
from routine_agent import GOAL, STEPS, ORDER, fields, click, allow

ROOT = "https://console.test/team/blue/tickets/{id}"
PAGES = {"Packaging": ("pack", "#pack"), "Carrier": ("ship", "#ship"), "Route": ("path", "#path")}
REVIEW = "Review quote"


def document(ticket, root, current, fault):
    links = "".join(f'<a href="{root}/{spec[0]}">{title}</a>'
                    for title, spec in PAGES.items() if title != current)
    if current:
        links += f'<a href="{root}">{REVIEW}</a>'
    if fault == "duplicate" and current == "Route":
        links += f'<a href="{root}/ship">Carrier</a>'
    if fault == "wrong-link" and current == "Route":
        links = links.replace(root+"/ship", ROOT.replace("{id}", "9050")+"/ship")
    table = ""
    if current:
        rows = "".join(f'<tr><td>{label}</td><td>{score}</td><td>{str(flag).lower()}</td>'
                       '<td><input type="checkbox"></td></tr>'
                       for label, score, flag in fields(ticket, current))
        table = (f'<table><caption>{current}</caption><thead><tr><th>Option</th><th>Score</th>'
                 f'<th>Eligible</th><th>Preview</th></tr></thead><tbody>{rows}</tbody></table>')
    # Only the app writes sessionStorage. The adapter has to read visible
    # summaries on the next document. Missing/present controls are observable.
    return f"""<!doctype html><style>
      body,table{{font:18px Arial}}a,output{{display:inline-block;padding:10px;margin:6px}}
      nav,aside{{min-height:60px}}td,th,caption{{padding:6px;text-align:left}}
      </style><nav>{links}</nav><aside></aside>{table}<script>
      const current={json.dumps(current)},fault={json.dumps(fault)},audit=[];
      const values=JSON.parse(sessionStorage.picks||'{{}}');
      for(const [key,value] of Object.entries(values)){{
        if(fault==='lost' && current==='Carrier' && key==='path')continue;
        const item=document.createElement('output');item.id=key;item.textContent=value;
        if(fault==='wrong-summary' && !current && key==='ship')item.textContent='another item';
        document.querySelector('aside').append(item);
      }}
      document.addEventListener('click',e=>{{
        if(e.target.matches('a'))audit.push(['page',e.target.textContent]);
        else if(e.target.matches('input')){{
          const label=e.target.closest('tr').cells[0].textContent;
          values[location.pathname.split('/').pop()]=label;
          sessionStorage.picks=JSON.stringify(values);
          audit.push(['select',current,label,e.isTrusted]);
        }}
        console.debug('fixture-action '+JSON.stringify(audit.at(-1)));
      }},true);
      </script>"""


async def open_ticket(context, ticket, fault=None):
    page = await context.new_page()
    key = str(7001+ticket)
    root = ROOT.replace("{id}", key)
    addresses = {root: None, **{f"{root}/{s[0]}": t for t, s in PAGES.items()}}
    requests, events = [], []
    # The test scorer keeps action evidence independently of the destination.
    # It never inspects a redirected document's storage or supplies inputs.
    def record(msg):
        if msg.type == "debug" and msg.text.startswith("fixture-action "):
            events.append(json.loads(msg.text.removeprefix("fixture-action ")))

    page.on("console", record)
    page.on("request", lambda r: requests.append(r.url) if r.is_navigation_request() else None)

    async def serve(route):
        url = route.request.url
        if not route.request.is_navigation_request():
            return await route.abort()
        if fault == "redirect" and url == root+"/ship":
            return await route.fulfill(status=302, headers={"Location": root+"/other"})
        if url not in addresses:
            return await route.fulfill(status=404, content_type="text/html", body="Another record")
        await route.fulfill(content_type="text/html", body=document(ticket, root, addresses[url], fault))

    await page.route("**/*", serve)
    await page.goto(root)
    await page.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())))")
    return page, key, requests, events


async def practice(reuse=True, fault=None):
    entries = []
    plans = calls = 0
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True, args=["--disable-background-networking"])
        try:
            context = await browser.new_context(offline=True, service_workers="block")

            async def next_step(goal, done, available):
                nonlocal plans
                plans += 1
                return ORDER[len(done)]

            async def step(instruction, on):
                nonlocal calls
                calls += 1
                await click(page, instruction, on)

            async def permit(prefix, index, record):
                return record == key and prefix[index] in STEPS

            async def travel(done, target, record):
                return record == key and (target is None or target in STEPS and target not in done)

            async def verify(order, record):
                return record == key and await page.locator("aside output").count() == len(STEPS)

            async with DraftRoutine(goal=GOAL, steps=STEPS, next_step=next_step, permit_step=permit,
                                    verify_complete=verify, scope="quote-pages", record_route=ROOT,
                                    pages=PAGES, review_link=REVIEW, permit_navigation=travel,
                                    authority=lambda: "demo", reversible_draft=True, agent_owns_input=True,
                                    agent_step=step, verify_observed=allow, approve=allow) as routine:
                for ticket in range(6):
                    before = plans, calls
                    active = fault if ticket == 5 else None
                    page, key, requests, events = await open_ticket(context, ticket, active)
                    try:
                        r = await routine.run(page, record_id=key, reuse=reuse, within_ms=10000)
                        selected = [e for e in events if e[0] == "select"]
                        expected = ORDER[:1] if active in ("wrong-link", "duplicate", "lost", "redirect") else ORDER
                        if (r["status"] != ("inspect" if active else "done") or r["completed"] != list(expected)
                                or [e[1] for e in selected] != list(expected)
                                or sum(e[3] for e in selected) != calls-before[1]):
                            raise RuntimeError(f"ticket {ticket+1}: {r}, {events}")
                        for _, title, label, _ in selected:
                            valid = [row for row in fields(ticket, title) if row[2]]
                            best = (min if title == "Packaging" else max)(valid, key=lambda v: v[1])
                            if label != best[0]:
                                raise RuntimeError("wrong selection")
                        entries.append(dict(record=key, plans=plans-before[0], agentSteps=calls-before[1],
                                            inputs={t: fields(ticket, t) for t in STEPS},
                                            requests=requests, events=events, **r))
                    finally:
                        await page.close()
        finally:
            await browser.close()
    return dict(teacher="offline Playwright script", modelCalls=0, reuse=reuse, fault=fault,
                plans=plans, agentSteps=calls, records=entries)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--direct", action="store_true")
    parser.add_argument("--fault", choices=["wrong-link", "duplicate", "lost", "redirect", "wrong-summary"])
    parser.add_argument("--trace", action="store_true")
    args = parser.parse_args()
    data = asyncio.run(practice(not args.direct, args.fault))
    if args.trace:
        print(json.dumps(data, indent=2))
    else:
        print("Offline Chromium | no model calls")
        for row in data["records"]:
            print(row["record"], row["status"], row["order_source"], row["agentSteps"],
                  "agent clicks", len(row["requests"]), "documents", row["witnessed"], row["reason"] or "")
