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


def document(ticket, root, current, fault, *, opaque=False, pages=PAGES, data=fields):
    links = "".join(f'<a href="{root}/{spec[0]}">{title}</a>'
                    for title, spec in pages.items() if title != current)
    if current:
        links += f'<a href="{root}">{REVIEW}</a>'
    if fault == "duplicate" and current == "Route":
        links += f'<a href="{root}/ship">Carrier</a>'
    if fault == "wrong-link" and current == "Route":
        links = links.replace(root+"/ship", ROOT.replace("{id}", "9050")+"/ship")
    if fault == "moved" and not current:
        links = links.replace(root+"/ship", root+"/v2")
    table = ""
    if current:
        extra = "<th>Cost</th>" if fault == "two-numbers" else ""
        rows = "".join(f'<tr><td>{label}</td><td>{score}</td><td>{str(flag).lower()}</td>'
                       '<td><input type="checkbox"></td>'
                       + (f'<td>{int(label[-1])*7}</td>' if extra else '') + '</tr>'
                       for label, score, flag in data(ticket, current))
        table = (f'<table><caption>{current}</caption><thead><tr><th>Option</th><th>Score</th>'
                 f'<th>Eligible</th><th>Preview</th>{extra}</tr></thead><tbody>{rows}</tbody></table>')
    # Only the app writes sessionStorage. The adapter has to read visible
    # summaries on the next document. Missing/present controls are observable.
    return f"""<!doctype html><style>
      body,table{{font:18px Arial}}a,output{{display:inline-block;padding:10px;margin:6px}}
      nav,aside{{min-height:60px}}td,th,caption{{padding:6px;text-align:left}}
      </style><nav>{links}</nav><aside></aside>{table}<script>
      const current={json.dumps(current)},fault={json.dumps(fault)},audit=[];
      const values=JSON.parse(sessionStorage.picks||'{{}}');
      const opaque={json.dumps(opaque)};
      const fields=opaque?{{ship:'r16',pack:'s08',path:'q31'}}:{{}};
      const entries=Object.entries(values);
      if(opaque&&{ticket}%2)entries.reverse();
      for(const [key,value] of entries){{
        if(fault==='lost' && current==='Carrier' && key==='path')continue;
        const item=document.createElement('output');item.id=fields[key]||key;item.textContent=value;
        if(fault==='renamed' && key==='path')item.id='different';
        if(fault==='ambiguous' && key==='ship')item.textContent=values.path;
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


async def open_ticket(context, ticket, fault=None, *, opaque=False, pages=PAGES, data=fields):
    page = await context.new_page()
    key = str(7001+ticket)
    root = ROOT.replace("{id}", key)
    addresses = {root: None, **{f"{root}/{s[0]}": t for t, s in pages.items()}}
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
        await route.fulfill(content_type="text/html", body=document(ticket, root, addresses[url], fault, opaque=opaque,
                                                                   pages=pages, data=data))

    await page.route("**/*", serve)
    await page.goto(root)
    await page.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())))")
    return page, key, requests, events


async def practice(reuse=True, fault=None, *, discover=False, opaque=False):
    if fault in ("renamed", "ambiguous", "moved") and not discover:
        raise ValueError("requires --discover")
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

            async def travel(done, target, record, *proposal):
                if discover:
                    # The isolated offline fixture grants read-only navigation
                    # within this test ticket. Production policy belongs to the host.
                    root = ROOT.replace("{id}", key)
                    url = proposal[0]["url"]
                    if target is None:
                        return record == key and url == root
                    if not url.startswith(root+"/") or proposal[0]["label"] != target:
                        return False
                return record == key and (target is None or target in STEPS and target not in done)

            async def verify(order, record):
                return record == key and await page.locator("aside output").count() == len(STEPS)

            if discover:
                layout = dict(discover_pages=True)
            else:
                manual = {"Carrier": ("ship", "#r16"), "Packaging": ("pack", "#s08"),
                          "Route": ("path", "#q31")} if opaque else PAGES
                layout = dict(pages=manual, review_link=REVIEW)
            async with DraftRoutine(goal=GOAL, steps=STEPS, next_step=next_step, permit_step=permit,
                                    verify_complete=verify, scope="quote-pages", record_route=ROOT,
                                    **layout, permit_navigation=travel,
                                    authority=lambda: "demo", reversible_draft=True, agent_owns_input=True,
                                    agent_step=step, verify_observed=allow, approve=allow) as routine:
                for ticket in range(6):
                    before = plans, calls
                    active = fault if ticket == 5 else None
                    page, key, requests, events = await open_ticket(context, ticket, active, opaque=opaque)
                    try:
                        r = await routine.run(page, record_id=key, reuse=reuse, within_ms=10000)
                        selected = [e for e in events if e[0] == "select"]
                        count = {"wrong-link": 1, "duplicate": 1, "lost": 1, "redirect": 1,
                                 "renamed": 1, "ambiguous": 2, "moved": 0}.get(active, 3)
                        expected = ORDER[:count]
                        status = "handoff" if active == "moved" else "inspect" if active else "done"
                        if (r["status"] != status or r["completed"] != list(expected)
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
    return dict(discover=discover, opaque=opaque, teacher="offline Playwright script", modelCalls=0, reuse=reuse, fault=fault,
                plans=plans, agentSteps=calls, records=entries)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--direct", action="store_true")
    parser.add_argument("--discover", action="store_true", help="derive paths and receipts from the current UI")
    parser.add_argument("--opaque", action="store_true", help="unrelated receipt IDs with changing display order")
    parser.add_argument("--fault", choices=["wrong-link", "duplicate", "lost", "redirect", "wrong-summary",
                                           "renamed", "ambiguous", "moved"])
    parser.add_argument("--trace", action="store_true")
    args = parser.parse_args()
    data = asyncio.run(practice(not args.direct, args.fault, discover=args.discover, opaque=args.opaque))
    if args.trace:
        print(json.dumps(data, indent=2))
    else:
        print("Offline Chromium | no model calls")
        for row in data["records"]:
            print(row["record"], row["status"], row["order_source"], row["agentSteps"],
                  "agent clicks", len(row["requests"]), "documents", row["witnessed"], row["reason"] or "")
