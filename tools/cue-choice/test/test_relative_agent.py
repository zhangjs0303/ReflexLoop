"""Validate state-dependent choices through the same Python and browser boundary."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from reflexloop_draft import DraftSession
try:
    from playwright.async_api import async_playwright
except ModuleNotFoundError:
    async_playwright = None
if async_playwright:
    from relative_agent import NEXT, TITLE, CASES, render, practice


@unittest.skipUnless(async_playwright, "local Python Playwright")
class Relative(unittest.IsolatedAsyncioTestCase):
    def options(self):
        return dict(scope="test", authority=lambda: "one", reversible_draft=True,
                    radio_group="preview", relative_choice=True)

    def test_requires_explicit_native_group(self):
        for change in [dict(relative_choice=1), dict(radio_group=None)]:
            with self.assertRaises(ValueError):
                DraftSession(**{**self.options(), **change}, approve=lambda *_: True, decide=lambda *_: "")

    async def test_selected_label_is_live_in_structured_policy_and_proposal(self):
        async with async_playwright() as pw:
            browser = await pw.chromium.launch(headless=True)
            try:
                page = await browser.new_page(offline=True)
                calls, grants = [], []

                async def decide(task):
                    calls.append(task["previousSelection"])
                    current = next(i for i, row in enumerate(task["rows"]) if row["text"] == calls[-1])
                    return next(row["text"] for row in task["rows"][current+1:] if row["values"]["Eligible"])

                async def allow(task, goal, mapping):
                    grants.append((task["previousSelection"], mapping["previousSelection"], goal["text"]))
                    return True

                async with DraftSession(**self.options(), decide=decide, approve=allow) as session:
                    for tag, table, start, _, expected in CASES[:6]:
                        await render(page, tag, table, start)
                        r = await session.run(page, caption=TITLE, instruction=NEXT, on=True, reuse_choice=True)
                        self.assertEqual(r["status"], "changed", r)
                        origin = f"{tag}-{start+1}"
                        self.assertEqual(grants[-1], (origin, origin, f"{tag}-{expected+1}"))
                    self.assertEqual(calls, ["A-1", "A-3", "B-2", "C-4"])
            finally:
                await browser.close()

    @unittest.skipUnless(sys.platform in ("darwin", "linux"), "POSIX storage")
    async def test_restart_preserves_contrast_and_two_checks(self):
        direct = await practice(restart=True, reuse=False)
        reuse = await practice(restart=True)
        records = reuse["records"]
        self.assertEqual([r["selected"] for r in records], [r["selected"] for r in direct["records"]])
        self.assertEqual([r["step"] for r in records if r["executor"] == "local"], [5, 6, 8])
        self.assertEqual([r["shadows"] for r in records[:4]], [0, 0, 1, 2])
        self.assertEqual([r["contrast"] for r in records[:4]], [False, True, True, True])
        self.assertEqual(records[4]["rule"], {"op": "next", "where": {"key": "Eligible", "value": True}})
        for k in ("table", "scores", "eligible", "instruction"):
            self.assertEqual(records[4][k], records[5][k])
        self.assertEqual([(r["start"], r["selected"]) for r in records[4:6]], [(1, 2), (2, 4)])
        self.assertEqual(records[6]["start"], records[7]["start"])
        self.assertNotEqual(records[6]["selected"], records[7]["selected"])
