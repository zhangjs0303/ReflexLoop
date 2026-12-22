"""Offline integration walkthrough. Train on one synthetic site, reuse on two others."""
import argparse
import asyncio
import json

from playwright.async_api import async_playwright
from journey_agent import GOAL, ROOT, ORDER, STEPS, allow, click, fields, open_ticket
from reflexloop_routine import DraftRoutine

# The receiving apps are isolated Chromium fixtures. These paths belong to
# their server, never to the learner. Only their overview templates are shared.
B = "https://staging.test/workbench/{id}/preview"
C = "https://office.test/quotes/{id}"
LINKS = {B: {"Carrier":"truck", "Packaging":"size", "Route":"trip"},
         C: {"Route":"map", "Packaging":"box", "Carrier":"vendor"}}


async def alternate(ctx, template, ticket, *, change=None):
    page = await ctx.new_page()
    key = str(7001+ticket)
    start = template.replace("{id}", key)
    names = dict(LINKS[template])
    if change == "moved":
        names["Carrier"] = "express"
    addresses = {start+"/"+slug:name for name, slug in names.items()}
    receipts = {name:f"v{n}" for n,name in enumerate(names)}
    requests, events = [], []

    def html(current):
        links = "".join(f'<a href="{url}">{title}</a>'
                        for url,title in addresses.items() if title != current)
        if current:
            back = "Back to draft" if template == B else "Show summary"
            links += f'<a href="{start}">{back}</a>'
        cols = ["Preview","Eligible","Option","Score"] if template == B else [
            "Score","Option","Preview","Eligible"]
        table = ""
        if current:
            rows = list(reversed(fields(ticket, current)))
            body = ""
            for label, score, eligible in rows:
                if change == "tie":
                    score = 1
                row = {"Option":label,"Eligible":str(eligible).lower(),"Score":score,
                       "Preview":'<input type="checkbox">'}
                body += "<tr>"+"".join(f"<td>{row[k]}</td>" for k in cols)+"</tr>"
            head = "".join(f"<th>{k}</th>" for k in cols)
            table = (f"<table><caption>{current}</caption><thead><tr>{head}</tr></thead>"
                     f"<tbody>{body}</tbody></table>")
            if change == "schema":
                table = table.replace("<th>Score</th>", "<th>Cost</th>")
        return f"""<!doctype html><style>
        body,table{{font:17px Arial}} td,th,caption{{padding:6px}}
        a,output{{display:inline-block;margin:8px;padding:6px}}
        nav,aside{{min-height:55px}}</style>
        <nav>{links}</nav><aside></aside>{table}
        <script>
        const ids={json.dumps(receipts)}, title={json.dumps(current)};
        const values=JSON.parse(sessionStorage.draft||'{{}}');
        for(const [name,value] of Object.entries(values).reverse()){{
            const el=document.createElement('output');
            el.name=ids[name];el.textContent=value;
            document.querySelector('aside').appendChild(el);
        }}
        document.addEventListener('click',e=>{{
            let action;
            if(e.target.matches('input')){{
                const label=e.target.closest('tr').cells[{cols.index("Option")}].textContent;
                values[title]=label;
                sessionStorage.draft=JSON.stringify(values);
                action=['select',title,label,e.isTrusted];
            }}else if(e.target.matches('a'))action=['page',e.target.textContent];
            console.debug('event '+JSON.stringify(action));
        }},true)</script>"""

    async def serve(route):
        url = route.request.url
        if not route.request.is_navigation_request() or url != start and url not in addresses:
            return await route.abort()
        requests.append(url)
        await route.fulfill(content_type="text/html", body=html(addresses.get(url)))

    def record(msg):
        if msg.text.startswith("event "):
            events.append(json.loads(msg.text[6:]))

    page.on("console", record)
    await page.route("**/*", serve)
    await page.goto(start)
    await page.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())))")
    return page,key,requests,events


async def practice():
    records, calls = [], []
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True)
        try:
            ctx = await browser.new_context(offline=True, service_workers="block")

            async def next_step(goal, done, remaining):
                calls.append("link")
                return ORDER[len(done)]

            async def agent(instruction, on):
                calls.append("row")
                await click(page, instruction, on)

            async def permit(source, dest, record):
                return source == ROOT and dest == template and dest in LINKS and record == key

            async def travel(done, title, record, proposal):
                home = template.replace("{id}", key)
                # The offline host grants only its own synthetic previews.
                return record == key and (proposal["url"] == home if title is None else
                    title in STEPS and title not in done and proposal["url"].startswith(home+"/"))

            async def step(prefix, index, record):
                return record == key and prefix[index] in STEPS

            async def check(task, goal, mapping):
                if template != ROOT and mapping.get("transferURL") != page.url:
                    return False
                return mapping["recordId"] == key and await allow(task,goal,mapping)

            async def complete(order, record):
                return record == key and await page.locator("aside output").count() == len(STEPS)

            async with DraftRoutine(
                goal=GOAL, steps=STEPS, record_route=ROOT, scope="offline-transfer",
                authority=lambda:"owner", discover_pages=True, reversible_draft=True,
                permit_transfer=permit, permit_navigation=travel, permit_step=step,
                next_step=next_step, agent_step=agent, agent_owns_input=True,
                verify_observed=check, approve=check, verify_complete=complete,
            ) as runner:
                for i, template in enumerate([ROOT]*4+[B,C]):
                    site = "A" if template == ROOT else "B" if template == B else "C"
                    before = len(calls)
                    page,key,requests,events = (await open_ticket(ctx,i,opaque=True) if site=="A"
                                                else await alternate(ctx,template,i))
                    try:
                        r = await runner.run(page, record_id=key, reuse=True,
                                             transfer_route=None if site=="A" else template)
                        records.append(dict(site=site, teacher=calls[before:], requests=requests,
                                            events=events, **r))
                        if r["status"] != "done" or site != "A" and len(calls) != before:
                            raise RuntimeError(records[-1])
                    finally:
                        await page.close()
        finally:
            await browser.close()
    return dict(teacher="offline Playwright script", modelCalls=0, records=records)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--trace", action="store_true")
    args = parser.parse_args()
    data = asyncio.run(practice())
    if args.trace:
        print(json.dumps(data, indent=2))
    else:
        print("Offline Chromium | scripted teacher | no model calls")
        for row in data["records"]:
            print(row["site"], row["status"], len(row["teacher"]), "teacher callbacks",
                  len(row["events"]), "actions", row["witnessed"])
