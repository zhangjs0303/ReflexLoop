"""An isolated Chromium source and a byte-level destination. No OS clicks."""
import base64
import importlib.util
import sys
import unittest
from test_screen_source import Sheet
from test_switch_bridge import Host
from canvas_source import CanvasSource


@unittest.skipUnless(importlib.util.find_spec("playwright"), "requires Python Playwright")
class CanvasChecks(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        from playwright.async_api import async_playwright, Error
        self.api_error = Error
        engine = await async_playwright().start()
        self.addAsyncCleanup(engine.stop)
        self.browser = await engine.chromium.launch(headless=True, args=["--disable-gpu"])
        self.addAsyncCleanup(self.browser.close)

    async def surface(self):
        t = Sheet()
        page = await self.browser.new_page(offline=True, viewport={"width": 300, "height": 240})
        await page.set_content('<!doctype html><style>body{margin:0}canvas{display:block}</style>'
                               '<canvas width="300" height="240"></canvas>')
        await page.evaluate("""async b => {
          const img = new Image();
          img.src = 'data:image/png;base64,' + b;
          await img.decode();
          document.querySelector("canvas").getContext("2d").drawImage(img,0,0);
        }""", base64.b64encode(t.png).decode("ascii"))
        return t, page, CanvasSource(page, revision=lambda: t.intent["revision"])

    async def test_pin_per_revision_and_retire(self):
        t, page, reader = await self.surface()
        async with reader:
            first = await reader.capture()
            self.assertEqual(await reader.capture(), first)
            t.intent["revision"] += 1
            await page.evaluate("document.querySelector('canvas').getContext('2d').fillRect(299,239,1,1)")
            self.assertNotEqual(await reader.capture(), first)
            self.assertEqual((reader.exports, reader.rechecks), (2, 1))
            t.intent["revision"] = 0
            with self.assertRaises(ValueError):
                await reader.capture()
        with self.assertRaises(RuntimeError):
            await reader.capture()

    async def test_pre_and_post_dispatch_single_pixel(self):
        for at in (2, 3, 4, 5):
            with self.subTest(check=at):
                t, page, reader = await self.surface()
                host = Host()
                async def capture():
                    t.captures += 1
                    if t.captures == at:
                        await page.evaluate("""() => {
                            const c = document.querySelector('canvas').getContext('2d');
                            c.fillStyle = '#fffffe'; c.fillRect(299,239,1,1);
                        }""")
                    return await reader.capture()
                t.capture = capture
                async with reader, host.session(row_source=t.source()) as session:
                    result = await session.run_rows()
                    self.assertEqual(result["sourceCaptures"], at, result)
                    self.assertEqual(result["status"], "inspect" if at == 5 else "handoff")
                    self.assertTrue(result["closed"])
                    self.assertEqual(len(host.clicks), int(at == 5))
                    self.assertEqual(reader.exports, 1)
                await page.close()

    async def test_reject_changed_surface_even_if_pixels_restored(self):
        for change in (
            "document.body.appendChild(document.createElement('aside')).remove()",
            "document.body.innerHTML=document.body.innerHTML",
            "document.styleSheets[0].insertRule('canvas{outline:0}')",
            "document.body.style.opacity='0.5'",
        ):
            with self.subTest(change=change):
                _, page, reader = await self.surface()
                async with reader:
                    await reader.capture()
                    await page.evaluate(change)
                    with self.assertRaises(self.api_error):
                        await reader.capture()
                    with self.assertRaises(RuntimeError):
                        await reader.capture()
                await page.close()

    async def test_unmatched_composition_and_lost_page(self):
        _, page, reader = await self.surface()
        await page.evaluate("document.querySelector('canvas').getContext('2d').clearRect(0,0,1,1)")
        async with reader:
            with self.assertRaises(self.api_error):
                await reader.capture()
        _, page, reader = await self.surface()
        async with reader:
            await reader.capture()
            await page.goto("about:blank")
            with self.assertRaises(self.api_error):
                await reader.capture()

    @unittest.skipUnless(sys.platform == "darwin", "Apple Vision")
    async def test_real_two_view_requests(self):
        from row_practice import practice
        items = await practice(screen=True, canvas_checks=True)
        self.assertTrue(all(x["passed"] for x in items))
        self.assertEqual([x["teacherChoices"] for x in items], [1,1,1,1,1,0,0,1,0,0])
        self.assertEqual(sum(len(x["events"]) for x in items), 8)
        for item in items:
            out = item["result"]
            self.assertEqual((out["sourceTransfers"], out["sourceExports"]), (1,1))
            self.assertEqual(out["canvasRechecks"], 2 if out["status"] == "already" else 4)


if __name__ == "__main__":
    unittest.main()
