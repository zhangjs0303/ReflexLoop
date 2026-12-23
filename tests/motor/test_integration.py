"""Run against an installed reflexloop-cu[motor] wheel. No device access."""
import base64
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import cv2
import numpy as np
from reflexloop import MotorMemory
from reflexloop.motor_window import WindowFeed

APP = "org.example.workspace"
GOAL = "local-observation"
WINDOW = dict(id=23,pid=56,app=APP)


def png(x=122, enabled=False, twin=False, far=False, noise=0):
    im = np.full((360,640,3),35,np.uint8)
    for cx in ([x,520] if twin else [x]):
        cv2.circle(im,(cx,180),23,(55,180,220) if enabled else (195,105,10),-1)
        cv2.line(im,(cx-8,180),(cx+8,180),(245,242,212),4)
        cv2.line(im,(cx,172),(cx,188),(245,242,212),4)
    im[0,0,0] = 32 + noise
    if far:
        im[24:75,483:555] = 150
    return cv2.imencode(".png",im)[1].tobytes()


def b64(data):
    return base64.b64encode(data).decode()


def step(m,x,i,*,outcome="verified",peek=True,noise=0,dx=0):
    before=png(x,noise=noise)
    if peek:
        m.predict(before)
    return m.observe(before=before,after=png(x,True,noise=noise),x=x+dx,y=180,episode=str(i),outcome=outcome)


class MemoryTest(unittest.TestCase):
    def setUp(self):
        self.m = MotorMemory(app=APP,goal=GOAL)
        self.addCleanup(self.m.close)

    def test_no_boxes_no_feedback_no_authority(self):
        m = self.m
        for i,x in enumerate((122,222,333,242,431)):
            r=step(m,x,i,outcome="unknown")
            self.assertEqual(r["reason"],"visual-only")
        self.assertEqual(m.status()["priorMatches"],4)
        self.assertEqual(m.predict(png(155))["kind"],"shadow")
        self.assertFalse(m.status()["inputControl"])
        self.assertEqual(m.predict(png(twin=True))["reason"],"ambiguous")

    def test_changed_far_away_is_not_a_sample(self):
        r=self.m.observe(before=png(),after=png(far=True),x=122,y=180,episode="go")
        self.assertTrue(r["changed"])
        self.assertEqual(r["reason"],"remote-only")
        self.assertFalse(r["learned"])
        self.assertEqual(self.m.status()["patterns"],0)

    def test_no_effect_ignored(self):
        r=self.m.observe(before=png(),after=png(),x=122,y=180,episode="go",outcome="verified")
        self.assertEqual(r["reason"],"no-effect")
        self.assertEqual(self.m.status()["recorded"],0)

    def test_timing_age_and_input_identity(self):
        step(self.m,122,1)
        self.m.predict(png(180))
        self.assertFalse(step(self.m,222,2,peek=False)["prior"])
        with patch("reflexloop.motor.time.monotonic",return_value=1):
            self.m.predict(png(250))
        with patch("reflexloop.motor.time.monotonic",return_value=32):
            self.assertFalse(step(self.m,250,3,peek=False)["prior"])
        self.assertEqual(self.m.status()["priorMatches"],0)
        self.assertEqual(self.m.status()["suggestions"],0)

    def test_position_evidence_ignores_corner_noise_and_operator_jitter(self):
        for i in range(4):
            step(self.m,122,i,noise=i,dx=i-2)
        self.assertGreaterEqual(self.m.status()["priorMatches"],2)
        self.assertEqual(self.m.status()["suggestions"],0)
        step(self.m,300,6)
        self.assertEqual(self.m.status()["suggestions"],1)

    def test_identical_episode_cannot_promote(self):
        for x in (150,268,346,205):
            step(self.m,x,1)
        self.assertEqual(self.m.status()["suggestions"],0)

    def test_rejections_quarantine_or_drop_template(self):
        for i,x in enumerate((120,220,320)):
            step(self.m,x,i)
        self.assertEqual(self.m.predict(png(418))["kind"],"suggestion")
        r=self.m.observe(before=png(twin=True),after=png(enabled=True,twin=True),
                         x=122,y=180,episode="rejected",outcome="rejected")
        self.assertFalse(r["learned"])
        self.assertEqual(self.m.status()["suggestions"],0)
        step(self.m,320,10,outcome="rejected")
        self.assertEqual(self.m.predict(png(320))["kind"],"abstain")

    def test_conflicting_action_withdraws_prior(self):
        for i,x in enumerate((120,220,320)):
            step(self.m,x,i)
        self.m.predict(png(322))
        r=self.m.observe(before=png(322),after=png(322,True),x=560,y=180,episode="other")
        self.assertFalse(r["matched"])
        self.assertEqual(self.m.status()["disagreements"],1)
        self.assertEqual(self.m.status()["suggestions"],0)

    def test_every_pair_must_agree(self):
        from reflexloop.motor import _item
        self.m._data["patterns"]=[_item({}) for _ in range(3)]
        spots = [dict(x=x,y=180,score=s,radius=5) for x,s in ((125,1),(120,.99),(130,.99))]
        with patch("reflexloop.motor.vision.locate",side_effect=spots):
            self.assertEqual(self.m.predict(png())["reason"],"competing-actions")

    def test_persistence_isolation_and_deletion(self):
        with tempfile.TemporaryDirectory() as root:
            p=Path(root)/"state"
            args=dict(app=APP,goal=GOAL,store=p)
            with MotorMemory(**args) as m:
                step(m,122,1,outcome="unknown")
                with self.assertRaisesRegex(RuntimeError,"memory-in-use"):
                    MotorMemory(**args)
            with self.assertRaises(RuntimeError):
                m.predict(png())
            f,=p.glob("*.json")
            self.assertEqual(f.stat().st_mode&0o777,0o600)
            self.assertNotIn(b64(png()),f.read_text())
            self.assertNotIn(GOAL,f.read_text())
            with MotorMemory(app=APP,goal="different",store=p) as other:
                self.assertEqual(other.predict(png())["reason"],"cold")
            with MotorMemory(**args) as m:
                self.assertEqual(m.predict(png(200))["x"],200)
                m.forget()
                self.assertFalse(f.exists())
                self.assertEqual(m.status()["patterns"],0)

    def test_corruption_is_never_overwritten(self):
        with tempfile.TemporaryDirectory() as root:
            args=dict(app=APP,goal=GOAL,store=root)
            with MotorMemory(**args) as m:
                step(m,180,1)
            f,=Path(root).glob("*.json")
            f.write_text('{"schema":1,"schema":1}')
            with self.assertRaisesRegex(ValueError,"duplicate-key"):
                MotorMemory(**args)
            self.assertEqual(f.read_text(),'{"schema":1,"schema":1}')

    def test_scope_and_coordinates(self):
        for x in (-1,True,1.0,650):
            with self.assertRaises(ValueError):
                self.m.observe(before=png(),after=png(enabled=True),episode="e",x=x,y=180)
        self.assertEqual(self.m.status()["observations"],0)
        with self.assertRaises(ValueError):
            MotorMemory(app=APP,goal=" ")


def entry(t=1000,x=122,preview=False):
    row=dict(window=23,pid=56,app=APP,width=640,height=360,before_ms=t)
    if preview:
        return dict(row,peek=b64(png(x)))
    return dict(row,x=x,y=180,down_ms=t+50,after_ms=t+755,before=b64(png(x)),after=b64(png(x,True)))


class AdapterTest(unittest.TestCase):
    def setUp(self):
        m=MotorMemory(app=APP,goal="observe")
        self.addCleanup(m.close)
        self.feed=WindowFeed(m,WINDOW)

    def test_peek_before_click_no_verified_label(self):
        for i,x in enumerate([140,220,310,405]):
            t=1000+i*1000
            with patch("reflexloop.motor_window.time.monotonic_ns",return_value=t*1_000_000):
                self.feed.accept(entry(t,x,True))
            ev=self.feed.accept(entry(t,x))
            self.assertTrue(ev["prior"])
            self.assertEqual(ev["reason"],"visual-only")
            self.assertNotIn("before",ev)
        self.assertEqual(self.feed.memory.status()["priorMatches"],3)
        self.assertEqual(self.feed.memory.status()["suggestions"],0)

    def test_late_prediction_never_counts(self):
        with patch("reflexloop.motor_window.time.monotonic_ns",return_value=1150*1_000_000):
            self.feed.accept(entry(preview=True))
        self.assertFalse(self.feed.accept(entry())["prior"])

    def test_wrong_process_window_geometry_time_or_outcome(self):
        for changes in (dict(window=27),dict(app="org.other"),dict(pid=45),dict(width=600),
                        dict(down_ms=3000),dict(after_ms=1010),dict(outcome="verified"),dict(x=True)):
            with self.assertRaises(ValueError):
                self.feed.accept(dict(entry(),**changes))
        self.assertEqual(self.feed.memory.status()["observations"],0)

    def test_status_only_and_no_unsolicited_execution(self):
        with tempfile.TemporaryDirectory() as temp:
            args=[sys.executable,"-Im","reflexloop","motor"]
            serve=args+["serve","--store",temp,"--app",APP,"--goal",GOAL]
            raw=b'{"op":"predict","op":"status"}\n{"op":"click"}\n{"op":"status"}\n'
            out=subprocess.run(serve,input=raw,capture_output=True,check=True,timeout=15)
            items=[json.loads(s) for s in out.stdout.splitlines()]
            self.assertEqual([r["ok"] for r in items],[False,False,True])
            self.assertFalse(items[2]["result"]["inputControl"])
            one=subprocess.run(args+["predict",*serve[5:]],input=png(),capture_output=True,check=True,timeout=15)
            self.assertEqual(json.loads(one.stdout)["kind"],"abstain")
            blocked=subprocess.run(args+["watch"],input=b"",capture_output=True,timeout=15)
            self.assertNotEqual(blocked.returncode,0)
            self.assertIn("select-window",blocked.stderr.decode())


if __name__=="__main__":
    unittest.main()
