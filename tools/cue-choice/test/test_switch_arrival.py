"""Wait for versioned work on an already authorized synthetic panel."""
import asyncio
import sys
import unittest
from test_switch_bridge import Host, data, images


def job(i=3, epoch=17):
    step = data["steps"][i]
    return dict(text=step["text"], on=step["on"], revision=epoch)


async def train(session, host):
    for i, step in enumerate(data["steps"][:3]):
        host.show(i)
        result = await session.set(step["text"], step["on"], allow_local=True)
        if result["status"] != "changed":
            raise AssertionError(result)
    host.show(3)


class Arrival(unittest.IsolatedAsyncioTestCase):
    async def test_no_instruction_means_no_grant_and_no_input(self):
        for reply in (None, {}, job(epoch=True), dict(job(), x=1), job(epoch=18)):
            with self.subTest(reply=reply):
                host = Host()
                grants = []
                host.permit = grants.append

                async def receive():
                    await asyncio.sleep(.03)
                    return reply

                async with host.session() as session:
                    r = await session.run_on_arrival(receive, revision=lambda: 17)
                    self.assertEqual(r["status"], "handoff", r)
                    self.assertEqual((host.reads, host.clicks, grants, host.scans), (0, [], [], 0))
                    self.assertNotIn("ticket", r.get("leadIn", {}))

    async def test_current_generation_can_be_created_after_observation_starts(self):
        host = Host()
        lease_reads, before_goal = [], []
        capture = host.capture
        delivered = False
        current = None

        async def observe():
            if host.panel == 1 and not delivered:
                before_goal.append(len(host.clicks))
            return await capture()

        def revision():
            if current is None:
                raise ValueError("no task yet")
            return current

        async def receive():
            nonlocal delivered, current
            await asyncio.sleep(.43)
            current = 17
            delivered = True
            return job()

        host.capture = observe
        async with host.session(return_lease=lambda: lease_reads.append(1)) as session:
            await train(session, host)
            r = await session.run_on_arrival(receive, revision=revision, allow_local=True,
                                             dispatch_within_ms=350)
            self.assertEqual(r["status"], "changed", r)
            self.assertGreaterEqual(len(before_goal), 3)
            self.assertEqual(set(before_goal), {3})
            self.assertEqual(lease_reads, [])
            self.assertGreaterEqual(r["watch"]["earlierSamples"], 3)
            self.assertGreaterEqual(r["watch"]["liveSamples"], 1)
            self.assertGreaterEqual(r["watch"]["spanMs"], 300)
            self.assertAlmostEqual(r["wallMs"], r["arrivalMs"] + r["afterArrivalMs"])
            self.assertEqual((host.reads, len(host.clicks)), (6, 4))
            self.assertNotIn("ticket", r["leadIn"])
            self.assertEqual(host.png, images[data["steps"][3]["after"]])
            follow = await session.set("SOLO", True, allow_local=True)
            self.assertEqual(follow["status"], "already")
            self.assertNotIn("earlierSamples", follow["watch"])

    async def test_old_frames_cannot_shorten_the_window(self):
        host = Host()
        first = asyncio.Event()
        capture = host.capture

        async def observe():
            if host.panel == 1:
                first.set()
            return await capture()

        async def receive():
            await first.wait()
            await asyncio.sleep(.38)
            return job()

        host.capture = observe
        async with host.session() as session:
            await train(session, host)
            out = await session.run_on_arrival(receive, revision=lambda: 17,
                                               allow_local=True, max_frames=1)
            self.assertEqual(out["status"], "changed", out)
            self.assertEqual(out["leadIn"]["samples"], 1)
            self.assertEqual(out["watch"]["earlierSamples"], 0)
            self.assertGreaterEqual(out["watch"]["liveSamples"], 4)
            self.assertGreaterEqual(out["watch"]["spanMs"], 300)

    async def test_guard_on_both_sides_of_arrival(self):
        for case in ("changed", "version", "account", "navigation", "expired", "revised"):
            with self.subTest(case=case):
                host = Host()
                capture, permit = host.capture, host.permit
                started, ready = asyncio.Event(), asyncio.Event()
                current = 17
                calls = 0

                async def observe():
                    nonlocal calls
                    if host.panel == 1:
                        calls += 1
                        if calls == 1:
                            started.set()
                            await ready.wait()
                            if case == "expired":
                                await asyncio.sleep(.14)
                        if calls == 2:
                            if case == "changed":
                                host.png = images[0]
                            if case == "version":
                                host.version += 1
                            if case == "navigation":
                                host.visit += 1
                            if case == "account":
                                host.owner = "another"
                    return await capture()

                async def grant(info):
                    nonlocal current
                    if case == "revised" and host.panel == 1:
                        current += 1
                    return await permit(info)

                async def receive():
                    await started.wait()
                    ready.set()
                    return job()

                host.capture, host.permit = observe, grant
                async with host.session() as session:
                    await train(session, host)
                    r = await session.run_on_arrival(receive, revision=lambda: current,
                                                     allow_local=True, max_frames=1,
                                                     dispatch_within_ms=80 if case == "expired" else 3000)
                    self.assertEqual((r["status"], r["dispatched"]), ("handoff", False), r)
                    self.assertEqual((host.reads, len(host.clicks)), (6, 3))
                    if case == "expired":
                        self.assertEqual(r["reason"], "dispatch-expired")
                        self.assertEqual(calls, 1)
                    if case in ("changed", "version"):
                        self.assertEqual(r["reason"], "visit-frame-changed")

    async def test_cancellation_and_frame_change_interrupt_the_queue(self):
        for mode in ("cancel", "change", "timeout"):
            host = Host()
            started, stopped = asyncio.Event(), asyncio.Event()
            capture = host.capture
            samples = 0

            async def observe():
                nonlocal samples
                samples += 1
                if mode == "change" and samples == 2:
                    host.version += 1
                return await capture()

            async def receive():
                started.set()
                try:
                    await asyncio.Event().wait()
                finally:
                    stopped.set()

            host.capture = observe
            async with host.session() as session:
                task = asyncio.create_task(session.run_on_arrival(
                    receive, revision=lambda: 1, timeout_ms=300 if mode == "timeout" else 4000))
                await asyncio.wait_for(started.wait(), 2)
                if mode == "cancel":
                    task.cancel()
                    with self.assertRaises(asyncio.CancelledError):
                        await task
                else:
                    r = await task
                    self.assertTrue(r["closed"])
                    if mode == "change":
                        self.assertEqual(r["reason"], "visit-frame-changed")
                await asyncio.wait_for(stopped.wait(), 1)
                self.assertFalse(host.clicks)
                self.assertEqual(host.reads, 0)

    async def test_same_visit_does_not_consume_the_next_job(self):
        host = Host()
        queue = asyncio.Queue()
        queue.put_nowait(job())
        async with host.session() as session:
            await train(session, host)
            out = await session.run_on_arrival(queue.get, revision=lambda: 17, allow_local=True)
            self.assertEqual(out["status"], "changed", out)
            queue.put_nowait(job(4))
            refused = await session.run_on_arrival(queue.get, revision=lambda: 17, allow_local=True)
            self.assertEqual(refused["reason"], "arrival-needs-new-visit")
            self.assertEqual(queue.qsize(), 1)
            self.assertFalse(refused["closed"])
            self.assertEqual(len(host.clicks), 4)

    async def test_bounds(self):
        async with Host().session(pixel_labels=True) as session:
            for opts in [dict(max_frames=k) for k in (0, 25, True)] + [
                    dict(early_layout=True, allow_local=True), dict(allow_local=1)]:
                with self.assertRaises(ValueError):
                    await session.run_on_arrival(lambda: None, revision=lambda: 0, **opts)

    @unittest.skipUnless(sys.platform == "darwin", "Apple Vision")
    async def test_local_ocr_can_finish_before_a_queue_message(self):
        host = Host()
        host.recognize = None

        async def receive():
            await asyncio.sleep(.42)
            return job()

        async with host.session(pixel_labels=True, mac_ocr="en-US") as session:
            await train(session, host)
            out = await session.run_on_arrival(receive, revision=lambda: 17, allow_local=True,
                                               early_layout=True)
            self.assertEqual(out["status"], "changed", out)
            self.assertTrue(out["watch"]["earlierLayout"])
            self.assertGreater(out["leadIn"]["layoutMs"], 0)
            self.assertEqual(host.reads, 6)


if __name__ == "__main__":
    unittest.main()
