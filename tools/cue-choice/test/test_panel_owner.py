"""Single-writer reservation lifecycle and real offline browser returns."""
import asyncio
import importlib.util
import sys
import unittest
from test_switch_bridge import ROOT
from panel_owner import PanelOwner


async def ok():
    return True


class Owner(unittest.IsolatedAsyncioTestCase):
    def owner(self, enabled=True, settled=ok):
        return PanelOwner(exclusive_writers=True, locked_returns=enabled, settled=settled)

    async def test_opt_in_and_render_barrier(self):
        with self.assertRaises(ValueError):
            PanelOwner(settled=ok, locked_returns=True)
        for enabled in (True, False):
            async def settle():
                with self.assertRaises(RuntimeError):
                    gate.visit()
                self.assertIsNone(gate.reservation())
                return True

            gate = self.owner(enabled, settle)
            leases = []
            async def request():
                leases.append(gate.reservation())
                await asyncio.sleep(0)
                self.assertIs(leases[-1], gate.reservation())
                return {"status":"already"}

            with self.assertRaises(ValueError):
                await gate.execute(request)
            await gate.update(ok, navigation=True)
            self.assertEqual(gate.visit(), 1)
            await gate.execute(request)
            self.assertIsNone(gate.reservation())
            if enabled:
                self.assertTrue(leases[0]._revoked)
            else:
                self.assertIsNone(leases[0])
            await gate.execute(request)
            self.assertIsNone(leases[-1])
            await gate.update(ok, navigation=True)
            await gate.update(ok)  # A notice invalidates a fresh return.
            self.assertEqual(gate.visit(), 2)
            await gate.execute(request)
            self.assertIsNone(leases[-1])

    async def test_concurrent_navigation_revokes_before_the_writer_runs(self):
        gate = self.owner()
        await gate.update(ok, navigation=True)
        entered, resume = asyncio.Event(), asyncio.Event()
        writes = []
        async def operation():
            entered.set()
            await resume.wait()
            return {"status":"changed", "dispatched":True}
        async def write():
            writes.append(1)

        pending = asyncio.create_task(gate.execute(operation))
        await entered.wait()
        lease = gate.reservation()
        with self.assertRaisesRegex(RuntimeError, "concurrent"):
            await gate.update(write, navigation=True)
        self.assertTrue(lease._revoked)
        self.assertFalse(writes)
        resume.set()
        out = await pending
        self.assertEqual(out["status"], "inspect")
        self.assertTrue(out["dispatched"])
        with self.assertRaises(RuntimeError):
            await gate.execute(operation)

    async def test_cancel_unsettled_or_unconfirmed_requires_new_owner(self):
        async def unset():
            return False
        bad = self.owner(settled=unset)
        with self.assertRaisesRegex(RuntimeError, "unsettled"):
            await bad.update(ok, navigation=True)
        with self.assertRaises(RuntimeError):
            await bad.update(ok, navigation=True)
        for failure in ("inspect", "cancel", "pending", "closed"):
            gate = self.owner()
            await gate.update(ok, navigation=True)
            holds = []
            async def work():
                holds.append(gate.reservation())
                if failure == "cancel":
                    raise asyncio.CancelledError()
                return dict(status="inspect" if failure == "inspect" else "handoff",
                            pendingHost=failure == "pending", closed=failure == "closed")
            if failure == "cancel":
                with self.assertRaises(asyncio.CancelledError):
                    await gate.execute(work)
            else:
                await gate.execute(work)
            self.assertTrue(holds[0]._revoked)
            with self.assertRaises(RuntimeError):
                gate.visit()


@unittest.skipUnless(importlib.util.find_spec("playwright"), "Python Playwright")
class BrowserOwner(unittest.IsolatedAsyncioTestCase):
    async def test_overlay_and_loss_prevent_real_browser_input(self):
        import json
        import subprocess
        from playwright.async_api import async_playwright
        from row_practice import Preview
        assets = json.loads(subprocess.check_output(["node", str(ROOT/"settings-view.cjs")]))
        async with async_playwright() as pw:
            browser = await pw.chromium.launch(headless=True, args=["--disable-gpu"])
            try:
                for case in ("notice","writer","lost","after"):
                    with self.subTest(case=case):
                        page = await browser.new_page(offline=True, service_workers="block",
                            viewport={"width":900,"height":570}, device_scale_factor=1)
                        await page.route("**/*", lambda route: route.abort())
                        await page.set_content(assets["markup"])
                        view = await page.evaluate_handle(assets["mount"], assets["defaults"])
                        h = Preview(page, view, locked_returns=True)
                        prior, permit, act = [], h.permit, h.act
                        armed = False

                        async def check(grant):
                            if armed and grant.get("action") and not prior:
                                prior.append(h.panel.reservation())
                                if case == "writer":
                                    with self.assertRaises(RuntimeError):
                                        await h.notice(True)
                                if case == "lost":
                                    h.panel.invalidate()
                            return await permit(grant)

                        async def apply(before, point, commit):
                            result = await act(before, point, commit)
                            if armed and case == "after":
                                h.panel.invalidate()
                            return result

                        h.permit, h.act = check, apply
                        async with h.session(False) as session:
                            await h.show(0)
                            for label in ("API","VPN","DNS"):
                                r = await h.panel.execute(session.set, label, True, allow_local=True)
                                self.assertEqual(r["status"], "changed", r)
                            await h.show(1)
                            r = await h.panel.execute(session.set, "Mail", True, allow_local=True)
                            self.assertEqual(r["status"], "changed", r)
                            await h.show(0)
                            if case == "notice":
                                await h.notice(True)
                            armed = True
                            events = len((await h.read())["events"])
                            r = await h.panel.execute(session.set, "DNS", False, allow_local=True)
                            self.assertEqual(r["status"], "inspect" if case=="after" else "handoff", r)
                            self.assertEqual(len((await h.read())["events"])-events, int(case=="after"))
                            if case != "notice":
                                self.assertTrue(prior[0]._revoked)
                        await page.close()
            finally:
                await browser.close()

    @unittest.skipUnless(sys.platform=="darwin", "Apple Vision")
    async def test_two_view_exact_return_still_checks_target_and_source(self):
        from row_practice import practice
        rows = await practice(screen=True, locked_returns=True)
        self.assertTrue(all(r["passed"] for r in rows))
        self.assertEqual([r["step"] for r in rows if r["result"]["watch"]["mode"]=="locked-return"], [10])
        for r in (rows[0], rows[5], rows[6]):
            self.assertGreaterEqual(r["result"]["watch"]["spanMs"], 300)
        last = rows[-1]
        self.assertEqual(last["result"]["watch"]["samples"], 2)
        self.assertEqual(last["result"]["sourceCaptures"], 5)
        self.assertEqual(last["delivery"]["grants"], 2)
        self.assertGreater(last["delivery"]["panelCaptures"], 2)
        self.assertEqual((rows[5]["label"],last["label"]), ("Mail","Chat"))
        self.assertEqual(last["events"][0]["text"], "Chat")
        self.assertTrue(last["events"][0]["trusted"])


if __name__ == "__main__":
    unittest.main()
