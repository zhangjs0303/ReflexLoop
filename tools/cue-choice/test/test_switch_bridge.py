"""No dependencies, GUI input or external models. A byte-level fake host."""
import asyncio
import base64
import json
from pathlib import Path
import sys
import tempfile
import unittest
import zlib

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from reflexloop_switch import SwitchSession

source = (ROOT / "samples" / "watch-panels.html").read_text(encoding="utf8")
data = json.loads(source.split("const {steps,pictures}=")[1].split(";\n")[0])
images = [base64.b64decode(s) for s in data["pictures"]]
labels = [
    [("BASS", 90, 142), ("LEAD", 90, 250), ("TONE", 90, 358), ("WAVE", 90, 466)],
    [("SOLO", 637, 179), ("ECHO", 637, 311), ("MUTE", 637, 443)],
    [("CYAN", 117, 250), ("GOLD", 339, 250), ("PINK", 561, 250), ("LIME", 783, 250)]
]


class Host:
    def __init__(self):
        self.version = 1
        self.owner = "one"
        self.panel = self.visit = self.step = self.reads = self.scans = 0
        self.clicks = []
        self.png = images[0]
        self.fail = None
        self.commit = None

    def show(self, i):
        self.step = i
        entry = data["steps"][i]
        panel = "ABC".index(entry["surface"])
        if self.panel != panel:
            self.version += 1
            self.visit += 1
            self.panel = panel
            self.png = images[entry["before"]]

    async def capture(self):
        return self.png, self.version

    async def recognize(self, png):
        self.scans += 1
        if self.fail == "account":
            self.owner = "two"
        if self.fail == "delay":
            await asyncio.sleep(3)
        lines = []
        for text, x, y in labels[self.panel]:
            l, top, w = [(139, y-20, 128), (447, y-20, 120), (x-60, 322, 120)][self.panel]
            lines.append(dict(text=text, x=l, y=top, width=w, height=40, confidence=1.0))
        return dict(width=900, height=570, lines=lines)

    async def read(self, png, text):
        self.reads += 1
        if self.panel != 0:
            raise AssertionError("a test transfer asked the fake teacher")
        # switch-pilot always sends a fresh, cleaned RGB PNG to its state
        # reader. Inspect a pixel, not the browser's PNG container bytes.
        if png[37:41] != b"IDAT" or png[24:26] != bytes([8, 2]):
            raise AssertionError("unexpected cleaned frame")
        raw = zlib.decompress(png[41:41+int.from_bytes(png[33:37], "big")])
        x, y = next((x, y) for name, x, y in labels[self.panel] if name == text)
        if raw[y*2701] != 0 or len(raw) != 2701*570:
            raise AssertionError("unexpected filtering")
        on = raw[y*2701+1+3*x+1] == 255
        return dict(op="observed", text=text, on=on)

    async def permit(self, grant):
        approved = [dict(text=name, x=x-26, y=y-26, width=52, height=52)
                    for name, x, y in labels[self.panel]]
        ok = approved == grant["inventory"] and self.fail != "reject"
        answer = dict(allowed=ok, uniformPolarity=True, verifiedMarks=ok, sameMarkFamily=ok)
        if grant.get("operation") == "observe":
            answer["allowObservation"] = ok
        return answer

    async def act(self, before, point, commit):
        self.commit = commit
        if self.fail == "late":
            self.visit += 1
        if self.fail == "no-commit":
            return await self.capture()
        entry = data["steps"][self.step]
        if before != await self.capture() or point != (entry["click"]["x"], entry["click"]["y"]):
            raise ValueError("wrong proposal")
        commit()
        self.clicks.append(point)
        if self.fail == "unconfirmed":
            raise RuntimeError()
        self.version += 1
        self.png = images[entry["after"]]
        return await self.capture()

    def session(self, **options):
        return SwitchSession(authority=lambda: self.owner, visit=lambda: self.visit,
                             capture=self.capture, recognize=self.recognize,
                             read_state=self.read, permit=self.permit, act=self.act,
                             exclusive_reversible=True, **options)


class TestSwitch(unittest.IsolatedAsyncioTestCase):
    @unittest.skipUnless(sys.platform in ("linux", "darwin"), "POSIX vault")
    async def test_recheck_in_new_worker(self):
        with tempfile.TemporaryDirectory() as directory:
            memory = dict(directory=directory, domain="offline-python-v1", retainCrops=True)
            host = Host()
            async with host.session(pixel_labels=True, memory=memory) as session:
                for i, entry in enumerate(data["steps"][:3]):
                    host.show(i)
                    r = await session.set(entry["text"], entry["on"], allow_local=True)
                    self.assertEqual(r["status"], "changed", r)
                self.assertEqual(await session.save_and_close(), {"saved": True})
            host = Host()
            async with host.session(pixel_labels=True, memory=memory) as session:
                for i, entry in enumerate(data["steps"][:2]):
                    host.show(i)
                    r = await session.set(entry["text"], entry["on"], allow_local=True)
                    self.assertEqual((r["stage"], r["route"]), ("active", ["agent", "local"][i]), r)
                self.assertEqual((host.reads, len(host.clicks)), (2, 2))
            host = Host()
            async with host.session(pixel_labels=True, memory=memory) as session:
                first = data["steps"][0]
                r = await session.set(first["text"], first["on"], allow_local=True)
                self.assertEqual(r["stage"], "observed", r)

    async def test_python_host(self):
        host = Host()
        async with host.session() as session:
            for i, entry in enumerate(data["steps"]):
                host.show(i)
                r = await session.set(entry["text"], entry["on"], allow_local=True)
                self.assertEqual((r["status"], r.get("route")), (entry["status"], entry["route"]), r)
                self.assertEqual(r["dispatched"], bool(entry["click"]))
                self.assertEqual(host.png, images[entry["after"]])
                self.assertLessEqual(r["elapsedMs"], r["wallMs"] + 5)
        self.assertEqual((host.reads, host.scans, len(host.clicks)), (6, 3, 8))
        with self.assertRaises(ValueError):
            host.commit()

    async def test_masked_pixels_across_views(self):
        host = Host()
        received = []
        callback = host.recognize

        async def scan(png):
            received.append(png)
            return await callback(png)

        host.recognize = scan
        async with host.session(pixel_labels=True) as session:
            for i, entry in enumerate(data["steps"]):
                host.show(i)
                r = await session.set(entry["text"], entry["on"], allow_local=True)
                self.assertEqual((r["status"], r["route"]), (entry["status"], entry["route"]), r)
        self.assertEqual((host.reads, len(received), len(host.clicks)), (6, 3, 8))
        raw = zlib.decompress(received[0][41:41+int.from_bytes(received[0][33:37], "big")])
        for _, x, y in labels[0]:
            start = y*2701+1+x*3
            self.assertEqual(raw[start:start+3], raw[start-96:start-93])

    async def test_preparation_does_not_send_an_action(self):
        for invalidate in (False, True):
            host = Host()
            async with host.session(pixel_labels=True) as session:
                for i, entry in enumerate(data["steps"][:3]):
                    host.show(i)
                    await session.set(entry["text"], entry["on"], allow_local=True)
                host.show(3)
                prime = await session.prepare()
                self.assertEqual(prime["status"], "prepared", prime)
                self.assertFalse(prime["dispatched"])
                self.assertEqual((host.reads, host.scans, len(host.clicks)), (6, 2, 3))
                if invalidate:
                    host.version += 1
                goal = data["steps"][3]
                out = await session.set(goal["text"], goal["on"], allow_local=True)
                self.assertEqual(out["status"], "handoff" if invalidate else "changed", out)
                self.assertEqual((len(host.clicks), host.scans, host.reads), (3 if invalidate else 4, 2, 6))
                if not invalidate:
                    self.assertEqual(out["watch"]["mode"], "prepared")

    async def test_planner_can_finish_before_or_after_local_ocr(self):
        for overlap in (True, False):
            with self.subTest(overlap=overlap):
                host = Host()
                scanned = asyncio.Event()
                recognize = host.recognize

                async def observe(png):
                    result = await recognize(png)
                    if host.panel == 1:
                        scanned.set()
                    return result

                host.recognize = observe
                async with host.session(pixel_labels=True) as session:
                    for i, entry in enumerate(data["steps"][:3]):
                        host.show(i)
                        await session.set(entry["text"], entry["on"], allow_local=True)
                    host.show(3)

                    async def decide():
                        if overlap:
                            await asyncio.wait_for(scanned.wait(), 3)
                        elif scanned.is_set():
                            return None
                        if len(host.clicks) != 3:
                            return None
                        return {k: data["steps"][3][k] for k in ("text", "on")}

                    out = await session.run_planned(decide, revision=lambda: 7, allow_local=True,
                                                    overlap=overlap, timeout_ms=5000)
                    self.assertEqual(out["status"], "changed", out)
                    self.assertEqual(out["timing"]["overlapMs"] > 0, overlap)
                    self.assertEqual((len(host.clicks), host.reads, host.scans), (4, 6, 2))
                    host.show(4)
                    entry = data["steps"][4]
                    result = await session.set(entry["text"], entry["on"], allow_local=True)
                    self.assertEqual(result["status"], entry["status"])

    async def test_planner_stale_at_commit_and_deadline(self):
        for fault in ("revision", "late", "invalid"):
            with self.subTest(fault=fault):
                host = Host()
                version = 6
                action = host.act

                async def change(before, point, commit):
                    nonlocal version
                    version += 1
                    return await action(before, point, commit)

                host.act = change

                async def choose():
                    if fault == "late":
                        await asyncio.sleep(5)
                    goal = {"text": "BASS", "on": True}
                    if fault == "invalid":
                        goal["allowLocal"] = True
                    return goal

                async with host.session() as session:
                    out = await session.run_planned(choose, revision=lambda: version, timeout_ms=3000,
                                                    dispatch_within_ms=100 if fault == "late" else 2500)
                    # Expiry during the watch interval can leave host I/O outstanding.
                    # Keep the quarantine stronger than a normal planner refusal.
                    if fault == "late":
                        self.assertEqual(out["reason"], "dispatch-expired", out)
                        self.assertTrue(out["closed"])
                    inspect = fault == "revision" or out.get("pendingHost", False)
                    self.assertEqual(out["status"], "inspect" if inspect else "handoff", out)
                    self.assertFalse(host.clicks)
                    self.assertFalse(out["dispatched"])

    async def test_early_layout_requires_isolated_local_ocr(self):
        host = Host()
        with self.assertRaises(ValueError):
            host.session(mac_ocr="auto", pixel_labels=True)  # two readers
        async with host.session(pixel_labels=True) as session:
            with self.assertRaises(ValueError):
                await session.run_planned(lambda: None, revision=lambda: 1,
                                          allow_local=True, early_layout=True)
        host.recognize = None
        for config in [dict(mac_ocr="auto"), dict(mac_ocr="xx", pixel_labels=True),
                       dict(pixel_labels=True)]:
            with self.assertRaises(ValueError):
                host.session(**config)
        self.assertEqual((host.scans, host.reads, host.clicks), (0, 0, []))

    @unittest.skipUnless(sys.platform == "darwin", "Apple Vision")
    async def test_mac_ocr_revisits(self):
        host = Host()
        host.recognize = None
        async with host.session(pixel_labels=True, mac_ocr="en-US") as session:
            for i, entry in enumerate(data["steps"]):
                host.show(i)

                async def decide():
                    return {k: entry[k] for k in ("text", "on")}

                out = await session.run_planned(decide, revision=lambda: i, allow_local=True,
                                                early_layout=True)
                self.assertEqual((out["status"], out.get("route")), (entry["status"], entry["route"]), out)
                self.assertEqual(out["dispatched"], bool(entry["click"]))
                self.assertEqual(host.png, images[entry["after"]])
                self.assertEqual(out["macOCR"]["starts"], int(i == 0))
                if i in (0, 3, 5):
                    self.assertGreaterEqual(out["macOCR"]["completed"], 1)
                else:
                    self.assertEqual(out["macOCR"]["completed"], 0)
                self.assertEqual(out["timing"]["layoutOverlapMs"] > 0, i in (3, 5))
                if i in (7, 8):
                    self.assertEqual(out["watch"]["mode"], "revisit")
                    self.assertGreaterEqual(out["watch"]["samples"], 4)
                    self.assertGreaterEqual(out["watch"]["spanMs"], 300)
            self.assertEqual(out["reason"], "watch-near-duplicate")
            self.assertEqual((host.scans, host.reads, len(host.clicks)), (0, 6, 8))

    @unittest.skipUnless(sys.platform == "darwin", "Apple Vision")
    async def test_mac_ocr_stale_visit_during_preview(self):
        host = Host()
        host.recognize = None
        capture = host.capture
        samples = 0

        async def sample():
            nonlocal samples
            if host.panel == 1:
                samples += 1
                if samples == 2:
                    host.visit += 1
            return await capture()

        host.capture = sample
        async with host.session(pixel_labels=True, mac_ocr="en-US") as session:
            for i, entry in enumerate(data["steps"][:3]):
                host.show(i)
                r = await session.set(entry["text"], entry["on"], allow_local=True)
                self.assertEqual(r["status"], "changed", r)
            host.show(3)

            async def goal():
                return {"text": "MUTE", "on": True}

            for opts in [dict(overlap=False, allow_local=True), dict(allow_local=False)]:
                with self.assertRaises(ValueError):
                    await session.run_planned(goal, revision=lambda: 0, early_layout=True, **opts)
            r = await session.run_planned(goal, revision=lambda: 0, early_layout=True, allow_local=True)
            self.assertEqual((r["status"], r["closed"], r["dispatched"]), ("handoff", True, False))
            self.assertEqual((samples, len(host.clicks), host.reads), (2, 3, 6))

    async def test_invalid_mode(self):
        with self.assertRaises(ValueError):
            Host().session(pixel_labels="false")

    async def test_abstention(self):
        for fault in ["account", "late", "no-commit", "unconfirmed", "reject"]:
            with self.subTest(fault=fault):
                host = Host()
                host.fail = fault
                async with host.session() as s:
                    r = await s.set("BASS", True)
                    self.assertEqual(r["status"], "handoff" if fault in ["account", "reject"] else "inspect")
                    self.assertEqual(len(host.clicks), int(fault == "unconfirmed"))
                    self.assertEqual(r["dispatched"], fault == "unconfirmed")
                    if fault != "reject":
                        self.assertTrue(r["closed"])

    async def test_timeout(self):
        host = Host()
        host.fail = "delay"
        async with host.session() as s:
            r = await s.set("BASS", True, timeout_ms=750)
            self.assertIn(r["status"], ["handoff", "inspect"])
            self.assertTrue(r["closed"])
            self.assertFalse(host.clicks)

    async def test_no_implicit_grant(self):
        with self.assertRaises(ValueError):
            SwitchSession(authority=None, visit=None, capture=None, recognize=None,
                          read_state=None, permit=None, act=None)


if __name__ == "__main__":
    unittest.main()
