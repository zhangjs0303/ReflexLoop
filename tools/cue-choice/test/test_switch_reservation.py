"""Deterministic fixture host, no desktop access, model or native OCR."""
import unittest
from test_switch_bridge import Host, data, images
from reflexloop_switch import PanelReservation


class Returns(unittest.IsolatedAsyncioTestCase):
    async def test_return_guards(self):
        for case in ("locked", "normal", "old", "different", "revoke", "dropped",
                     "spent", "wrong_visit", "after", "before", "malformed"):
            with self.subTest(case=case):
                host = Host()
                hold = None
                permit, act = host.permit, host.act

                async def check(grant):
                    nonlocal hold
                    if host.visit == 2:
                        if case == "different":
                            hold = PanelReservation(host.visit)
                        if case == "dropped":
                            hold = None
                        if case == "revoke":
                            hold.revoke()
                    return await permit(grant)

                async def apply(before, point, commit):
                    if host.visit == 2 and case == "before":
                        hold.revoke()
                    frame = await act(before, point, commit)
                    if host.visit == 2 and case == "after":
                        hold.revoke()
                    return frame

                host.permit, host.act = check, apply
                async with host.session(return_lease=lambda: hold) as session:
                    for i, step in enumerate(data["steps"][:4]):
                        host.show(i)
                        if i == 3:
                            hold = PanelReservation(host.visit)
                        out = await session.set(step["text"], step["on"], allow_local=True)
                        self.assertEqual(out["status"], "changed", out)
                    self.assertEqual(out["watch"]["mode"], "observe")
                    self.assertGreaterEqual(out["watch"]["samples"], 4)
                    hold.revoke()
                    host.show(8)
                    hold = PanelReservation(host.visit)
                    if case == "normal":
                        hold = None
                    if case == "malformed":
                        hold = True
                    if case == "wrong_visit":
                        hold = PanelReservation(host.visit - 1)
                    if case == "spent":
                        hold._take(host.visit)
                    if case == "old":
                        host.png = images[0]
                    out = await session.set("LEAD", False, allow_local=True)
                    if case in ("locked", "normal"):
                        self.assertEqual(out["status"], "changed", out)
                        self.assertEqual(out["watch"]["mode"], "locked-return" if case == "locked" else "revisit")
                        if case == "locked":
                            self.assertEqual(out["watch"]["samples"], 2)
                        else:
                            self.assertGreaterEqual(out["watch"]["spanMs"], 300)
                        self.assertEqual(host.png, images[0])
                    elif case in ("before", "after"):
                        self.assertEqual(out["status"], "inspect")
                        self.assertTrue(out["closed"])
                    else:
                        self.assertEqual(out["status"], "handoff", out)
                        if case == "old":
                            self.assertEqual(out["reason"], "watch-return-drift")
                    fired = case in ("locked", "normal", "after")
                    self.assertEqual(out["dispatched"], fired)
                    self.assertEqual(len(host.clicks), 4 + int(fired))
                    self.assertEqual((host.scans, host.reads), (2, 6))

    async def test_invalid_owner(self):
        for v in (-1, True, 1.0, 2**53, "2"):
            with self.assertRaises(ValueError):
                PanelReservation(v)
        with self.assertRaises(ValueError):
            Host().session(return_lease=True)


if __name__ == "__main__":
    unittest.main()
