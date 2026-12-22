"""Offline Python Playwright example. The teacher here is a sorting function."""
import argparse
import asyncio
import json
import time
from playwright.async_api import async_playwright
from reflexloop_draft import DraftSession

TITLE = "Review queue"
HIGHEST = "Preview the highest score among eligible items"
LOWEST = "Preview the lowest score among eligible items"
# Reuse the filtered-maximum regression and add a goal reversal and return.
CASES = [
    ([9, 6, 4, 3], [0, 1, 1, 0], HIGHEST, 1),
    ([3, 2, 8, 4], [1, 0, 0, 1], HIGHEST, 3),
    ([6, 8, 4, 7], [1, 0, 1, 0], HIGHEST, 0),
    ([1, 3, 4, 7], [0, 1, 1, 0], HIGHEST, 2),
    ([10, 5, 7, 8], [0, 1, 0, 1], HIGHEST, 3),
    ([10, 5, 7, 8], [0, 1, 0, 1], LOWEST, 1),
    ([11, 9, 8], [0, 1, 1], HIGHEST, 1),
]


async def populate(page, index):
    scores, flags, _, _ = CASES[index]
    columns = ["Item", "Score", "Eligible", "Preview"]

    def row(values, tag):
        if index % 2:
            values = values[::-1]
        return "<tr>" + "".join(f"<{tag}>{v}</{tag}>" for v in values) + "</tr>"

    data = "".join(row([f"Item-{index}-{k}", n, str(bool(flags[k])).lower(),
                        '<input type="checkbox">'], "td") for k, n in enumerate(scores))
    await page.set_content(
        '<!doctype html><style>table{font:18px Arial}th,td,caption{padding:8px}</style>'
        f'<table><caption>{TITLE}</caption><thead>{row(columns,"th")}</thead>'
        f'<tbody>{data}</tbody></table>')
    await page.evaluate("()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())))")


async def choose(task):
    options = [r for r in task["rows"] if r["values"]["Eligible"]]
    pick = max if task["instruction"] == HIGHEST else min
    return pick(options, key=lambda r: r["values"]["Score"])["text"]


async def allow(task, goal, mapping):
    return (mapping["checkColumn"] == "Preview" and goal["on"] is True and
            any(r["text"] == goal["text"] and r["values"]["Eligible"] for r in task["rows"]))


async def practice(reuse=True):
    start = time.monotonic()
    entries = []
    async with async_playwright() as driver:
        browser = await driver.chromium.launch(headless=True, args=["--disable-background-networking"])
        try:
            context = await browser.new_context(offline=True, service_workers="block")
            async with DraftSession(scope="preview-v1", authority=lambda: "offline",
                                    reversible_draft=True, decide=choose, approve=allow) as session:
                for i, (scores, _, instruction, winner) in enumerate(CASES):
                    page = await context.new_page()
                    try:
                        await populate(page, i)
                        r = await session.run(page, instruction=instruction, caption=TITLE,
                                              on=True, reuse_choice=reuse)
                        actual = await page.locator("input").evaluate_all("xs=>xs.map(x=>x.checked)")
                        if r["status"] != "changed" or actual != [j == winner for j in range(len(scores))]:
                            raise RuntimeError(f"step {i+1} failed: {r.get('reason', r['status'])}")
                        entries.append({"step": i+1, "source": r["choice"]["source"],
                                        "memory": r["memory"], "actual": actual,
                                        "stage": r["choice"]["stage"], "hostMs": r["hostMs"]})
                    finally:
                        await page.close()
        finally:
            await browser.close()
    return {"teacher": "offline Python sort", "reuse": reuse, "entries": entries,
            "totalMs": (time.monotonic()-start)*1000}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--direct", action="store_true")
    parser.add_argument("--trace", action="store_true")
    args = parser.parse_args()
    trace = asyncio.run(practice(not args.direct))
    if args.trace:
        print(json.dumps(trace))
    else:
        print(trace["teacher"], "/ fresh page per task / no model calls")
        for e in trace["entries"]:
            print(e["step"], e["memory"], e["source"], e["stage"],
                  "row", e["actual"].index(True)+1, round(e["hostMs"], 1), "ms")
