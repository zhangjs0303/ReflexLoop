"""Headless, offline walkthrough of action agreement with no paired record."""
import argparse
import asyncio
import json
from pathlib import Path

from playwright.async_api import async_playwright
from reflexloop_routine import DraftRoutine, FieldAdvisor, match_field_words
from transfer_agent import B, C, ROOT, GOAL, ORDER, STEPS, allow, open_ticket, alternate


async def practice(*, ending="split", capture=None, clarify=False, named=True,
                   propose=None, verify=None, verify_complete=None, limit=1,
                   worker=None, routine_storage=None):
    if ending not in ("split","half-tie"):
        raise ValueError("unknown fixture")
    if capture is not None:
        capture.mkdir(exist_ok=False)
    traces, calls, grants = [], [], []
    queries, reviews = [], []
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True)
        try:
            ctx = await browser.new_context(offline=True, service_workers="block")

            async def ask(name, candidates):
                queries.append([name, list(candidates)])
                if propose is not None:
                    return await propose(name, candidates)
                return await match_field_words(name, candidates)

            async def confirm(url, title, source, target):
                reviews.append([title,source,target])
                if verify is not None:
                    return await verify(url,title,source,target)
                # Independent fixture metadata. Does not expose any row or value.
                return (url == page.url and title == "Route" and source == "Score"
                        and target == "Quote score" and named)

            advisor = FieldAdvisor(propose=ask,verify=confirm,max_questions=limit) if clarify else None

            async def plan(goal, titles):
                calls.append("plan")
                return ORDER

            async def teacher(instruction, on):
                calls.append("row")
                caption = next(k for k, spec in STEPS.items() if spec == (instruction,on))
                candidates = []
                for row in await page.get_by_role("table",name=caption).locator("tbody tr").all():
                    _, score, eligible, _, _ = await row.locator("td").all_inner_texts()
                    if eligible == "true":
                        candidates.append((int(score),row))
                pick = min if "lowest" in instruction else max
                await pick(candidates,key=lambda item:item[0])[1].get_by_role("checkbox").check()

            async def transfer(src,dest,record):
                return src == ROOT and dest == template and dest in (B,C) and record == key

            async def permit(source,dest,caption,groups):
                # The fixture owner guarantees a permutation within each type.
                # No mapping between the two numeric columns is supplied.
                return (source == ROOT and template in (B,C) and dest == page.url
                        and caption in STEPS and len(groups) == 4)

            async def approve(task,goal,mapping):
                if template == ROOT:
                    return await allow(task,goal,mapping)
                grants.append(dict(target=goal["text"],groups=mapping["columnGroups"]))
                return (mapping["transferURL"] == page.url and mapping["recordId"] == key
                        and mapping["checkColumn"] == "预览" and "sourceColumns" not in mapping
                        and goal["on"] and any(r["text"] == goal["text"] and r["values"]["可选"]
                                               for r in task["rows"]))

            async def record_table():
                # An observer on the offline fixture, after the decision. No
                # screenshot or score goes into either the agent or the habit.
                table = page.locator("table")
                state = await table.evaluate("""t => ({
                    headers: Array.from(t.tHead.rows[0].cells, c=>c.innerText),
                    rows: Array.from(t.tBodies[0].rows, r=>Array.from(r.cells,
                        c=>c.firstElementChild?.checked ?? c.innerText))
                })""")
                filename = key if clarify else change
                await page.screenshot(path=capture/(filename+".png"),clip=await table.bounding_box(),
                                      caret="initial",scale="css")
                (capture/(filename+".json")).write_text(
                    json.dumps(state,ensure_ascii=False,indent=2),encoding="utf-8")

            async def nav(done,title,record,proposal):
                if capture is not None and template == C and done == ("Route",):
                    await record_table()
                root = template.replace("{id}",key)
                return record == key and (proposal["url"] == root if title is None else
                    title in STEPS and title not in done and proposal["url"].startswith(root+"/"))

            async def step(prefix,index,record):
                return record == key and prefix[index] in STEPS

            async def complete(order,record):
                if verify_complete is not None and not await verify_complete(order,record):
                    return False
                return record == key and await page.locator("aside output").count() == len(STEPS)

            async with DraftRoutine(
                goal=GOAL,steps=STEPS,record_route=ROOT,scope="offline-agreement",
                authority=lambda:"owner",discover_pages=True,reversible_draft=True,
                plan=plan,agent_step=teacher,agent_owns_input=True,
                permit_transfer=transfer,permit_permutations=permit,permit_navigation=nav,
                field_advisor=advisor,routine_storage=routine_storage,
                permit_step=step,verify_observed=approve,approve=approve,verify_complete=complete,
            ) as runner:
                jobs = [(ROOT,i,"two-numbers") for i in range(4)]
                # Reopen a clean copy of C's last ticket, with only one cell
                # changed. There is no submit or external state on this fixture.
                if clarify:
                    jobs.extend([(C,4,"two-numbers"),(C,5,ending),(C,6,"two-numbers")])
                else:
                    jobs.extend([(B,4,"two-numbers"),(C,5,"two-numbers"),(C,5,ending)])
                if worker is not None:
                    jobs = [jobs[worker]]
                for template,i,change in jobs:
                    start,previous = len(calls),len(grants)
                    if ctx.pages:
                        raise RuntimeError("old page still open")
                    page,key,requests,events = (await open_ticket(ctx,i,change,opaque=True)
                                                if template == ROOT else await alternate(ctx,template,i,change=change,named=clarify and named))
                    try:
                        r = await runner.run(page,record_id=key,reuse=True,
                                             transfer_route=None if template == ROOT else template)
                        site = "A" if template == ROOT else "B" if template == B else "C"
                        traces.append(dict(site=site,case=change,teacher=calls[start:],
                                           **(dict(node_pid=runner._session._p.pid) if worker is not None else {}),
                                           approvals=grants[previous:],requests=requests,events=events,**r))
                        if template != ROOT and len(calls) != start:
                            raise RuntimeError("unexpected teacher request")
                        if r["status"] != "done":
                            if capture is not None and template == C and r.get("stopped_at") == "Route":
                                await record_table()
                            break
                    finally:
                        await page.close()
        finally:
            await browser.close()
    return dict(teacher="offline Playwright script",modelCalls=0,records=traces,
                **(dict(questions=queries,reviews=reviews) if clarify else {}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--trace",action="store_true")
    parser.add_argument("--ending",choices=("split","half-tie"),default="split")
    parser.add_argument("--capture",type=Path,help="save the two offline C tables in a new directory")
    parser.add_argument("--clarify",action="store_true",help="allow one offline field question")
    args = parser.parse_args()
    result = asyncio.run(practice(ending=args.ending,capture=args.capture,clarify=args.clarify))
    if args.trace:
        print(json.dumps(result,indent=2,ensure_ascii=False))
    else:
        for r in result["records"]:
            print(r["site"],r["case"],r["status"],r["reason"] or "-",
                  len(r["teacher"]),"teacher calls,",len(r["approvals"]),"transfer approvals")
    if args.clarify:
        if not args.trace:
            print("Field questions:",result["questions"],"checks:",len(result["reviews"]))
        if (len(result["records"]) != 7 or any(r["status"]!="done" for r in result["records"])
                or len(result["questions"])!=1 or len(result["reviews"])!=2):
            raise SystemExit("unexpected clarification result")
        raise SystemExit(0)
    last = result["records"][-1]
    expected = "agreement-disputed" if args.ending == "split" else "agreement-undefined"
    if (len(result["records"]) != 7 or last["reason"] != expected or
            last["events"] != [["page","Route"]] or last["approvals"]):
        raise SystemExit("unexpected offline result")
