"""An offline Playwright agent keeps its own click tool. No model or account."""
import argparse
import asyncio
import json
import tempfile
from contextlib import AsyncExitStack
from playwright.async_api import async_playwright
from draft_practice import CASES, HIGHEST, LOWEST, TITLE, allow, populate
from reflexloop_draft import DraftSession


async def existing_step(page, instruction, on, *, radio=False):
    """Example agent, not part of the learner. Reads the current page only."""
    if instruction not in (HIGHEST, LOWEST):
        raise ValueError("unexpected task")
    headers = await page.locator("thead th").all_inner_texts()
    candidates = []
    for row in await page.locator("tbody tr").all():
        fields = dict(zip(headers, await row.locator("td").all_inner_texts()))
        if fields["Eligible"] == "true":
            candidates.append((int(fields["Score"]), row))
    pick = max if instruction == HIGHEST else min
    _, row = pick(candidates, key=lambda item: item[0])
    await row.get_by_role("radio" if radio else "checkbox").set_checked(on)
    # The existing tool returns no target, selector, coordinates or screenshots.


async def make_radio(page, previous):
    # Initialize a different, reversible draft mode before observation.
    # No winning row or agent reply is passed to the page.
    await page.evaluate("""previous => {
        document.querySelectorAll('table input').forEach((x,i)=>{
          x.type='radio'; x.name='preview'; x.checked=i===previous;
        });
        document.body.insertAdjacentHTML('beforeend',
          '<input type=radio name=layout checked><input type=radio name=layout>');
    }""", previous)


async def practice(reuse=True, restart=False, *, radio=False):
    records = []
    with tempfile.TemporaryDirectory(prefix="rl-observer-") as directory:
        storage = dict(directory=directory, domain="isolated-draft", retain_evidence=True) if restart else None
        async with async_playwright() as pw, AsyncExitStack() as stack:
            browser = await pw.chromium.launch(headless=True, args=["--disable-background-networking"])
            stack.push_async_callback(browser.close)
            context = await browser.new_context(offline=True, service_workers="block")
            active = None
            calls = checks = grants = 0

            async def step(instruction, on):
                nonlocal calls
                calls += 1
                await existing_step(active, instruction, on, radio=radio)

            async def policy(task, goal, mapping):
                if radio and (mapping["radioGroup"] != "preview" or
                              mapping["previousSelection"] != prior_name):
                    return False
                return await allow(task, goal, mapping)

            async def verify(task, goal, mapping):
                nonlocal checks
                checks += 1
                # A read-only policy check after the agent's own action.
                return await policy(task, goal, mapping)

            async def approve(task, goal, mapping):
                nonlocal grants
                grants += 1
                return await policy(task, goal, mapping)

            def worker():
                return DraftSession(scope="queue-v1", authority=lambda: "isolated-preview",
                                    reversible_draft=True, agent_owns_input=True,
                                    radio_group="preview" if radio else None,
                                    agent_step=step, verify_observed=verify, approve=approve, storage=storage)

            client = None if restart else await stack.enter_async_context(worker())
            for i, (scores, _, instruction, winner) in enumerate(CASES):
                async with AsyncExitStack() as single:
                    active = await context.new_page()
                    single.push_async_callback(active.close)
                    await populate(active, i)
                    if radio:
                        previous = i % 3
                        prior_name = f"Item-{i}-{previous}"
                        await make_radio(active, previous)
                    await active.evaluate("""() => {
                      window.audit = [];
                      document.addEventListener('click', e => window.audit.push(e.isTrusted), true);
                    }""")
                    session = client or await single.enter_async_context(worker())
                    before = calls, checks, grants
                    r = await session.run(active, instruction=instruction, caption=TITLE, on=True, reuse_choice=reuse)
                    actual = await active.locator("table input").evaluate_all("xs=>xs.map(x=>x.checked)")
                    events = await active.evaluate("window.audit")
                    agent = r.get("executor") == "agent"
                    delta = [n-m for n, m in zip((calls, checks, grants), before)]
                    ok = (r["status"] == "changed" and r["choice"]["accepted"]
                          and r["choice"]["source"] == r["executor"]
                          and actual == [j == winner for j in range(len(scores))]
                          and events == [agent] and delta == ([1, 1, 0] if agent else [0, 0, 1]))
                    extra = {}
                    if radio:
                        peers = await active.locator("body > input").evaluate_all("xs=>xs.map(x=>x.checked)")
                        ok = ok and peers == [True, False] and r["route"] == "native-radio" and not actual[previous]
                        extra = dict(previous=previous+1, peers=peers)
                    if not ok:
                        raise RuntimeError(f"step {i+1} requires inspection: {r.get('reason', r['status'])}")
                    records.append(dict(**extra, step=i+1, executor=r["executor"], stage=r["choice"]["stage"],
                                        instruction=instruction, states=actual, trustedClicks=events,
                                        agentSteps=delta[0], afterChecks=delta[1], beforeGrants=delta[2]))
    return dict(teacher="offline Playwright script", modelCalls=0, reuse=reuse, restartWorker=restart,
                agentSteps=calls, afterChecks=checks, beforeGrants=grants, records=records)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--direct", action="store_true")
    parser.add_argument("--restart", action="store_true", help="fresh Node worker on each page")
    parser.add_argument("--radio", action="store_true", help="replace the selected item in a native radio group")
    parser.add_argument("--trace", action="store_true")
    args = parser.parse_args()
    data = asyncio.run(practice(not args.direct, args.restart, radio=args.radio))
    if args.trace:
        print(json.dumps(data, indent=2))
    else:
        print("Offline Playwright script | one isolated page per step | no model calls")
        for item in data["records"]:
            print(item["step"], item["executor"], item["stage"],
                  *([item["previous"], "->"] if args.radio else ["row"]), item["states"].index(True)+1)
        print(data["agentSteps"], "agent clicks,", data["beforeGrants"], "local clicks")
