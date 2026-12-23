"""Synthetic unit checks for the appearance matcher. No desktop or account."""
import base64
import json
from pathlib import Path
import struct
import sys
import unittest
import zlib

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "python" / "reflexloop"))
try:
    from motor_vision import describe, effect, frame, locate
finally:
    sys.path.pop(0)


def png(a):
    return cv2.imencode(".png", a)[1].tobytes()


def chunk(tag, rest=b""):
    data = tag + rest
    return struct.pack(">I",len(rest)) + data + struct.pack(">I",zlib.crc32(data))


def paper(shape=(380, 672)):
    a = np.full((*shape, 3), (30, 28, 32), np.uint8)
    cv2.line(a, (0, 30), (shape[1]-1, 30), (99, 94, 100), 2)
    return a


def icon(a, x, y, color=(214, 201, 30)):
    # Concave glyph, no text, rectangular region or layout metadata.
    polygon = np.array([[-18, 0],[-2,-19],[12,-19],[3,-5],[19,-5],
                        [-4,22],[-2,5],[-18,5]], np.int32)
    cv2.fillPoly(a, [polygon + [x,y]], color, lineType=cv2.LINE_AA)
    return a


class Decoder(unittest.TestCase):
    def test_single_png_bounds(self):
        a = icon(paper(), 80, 90)
        raw = png(a)
        self.assertTrue(np.array_equal(a, frame(raw)))
        # No extraction of strings or interpretation of file metadata.
        extra = raw[:33] + chunk(b"tEXt", b"title\0private") + raw[33:]
        self.assertTrue(np.array_equal(frame(raw),frame(extra)))
        forged = raw[:16] + struct.pack(">II", 100000, 500000) + raw[24:]
        animated = raw[:33] + chunk(b"acTL",struct.pack(">II",2,0)) + raw[33:]
        for invalid in (b"", b"bad", raw[:-6], raw+b"garbage", raw+raw, forged, animated, None):
            with self.assertRaises(ValueError):
                frame(invalid)

    def test_gray_and_hidden_colors(self):
        gray = np.full((40,40), 193, np.uint8)
        self.assertEqual(frame(png(gray)).shape, (40,40,3))
        a = cv2.cvtColor(paper(), cv2.COLOR_BGR2BGRA)
        a[:90, :90, 3] = 0
        rendered = frame(png(a))
        self.assertEqual(rendered[:90,:90].max(),0)
        self.assertTrue(np.array_equal(rendered[90:], a[90:,:,:3]))


class Predictions(unittest.TestCase):
    def setUp(self):
        self.a = icon(paper(), 240, 220)
        self.d = describe(self.a, 242, 221)

    def reject(self, answer):
        self.assertNotIn("x", answer)
        self.assertNotIn("y", answer)
        self.assertIn("reason", answer)

    def test_anchor_pixel_offset_and_json_round_trip(self):
        packed = json.dumps(self.d)
        self.assertLess(len(packed),110000)
        key = json.loads(packed)
        self.assertNotIn("x", key)
        self.assertNotIn("y", key)
        img = frame(base64.b64decode(key["patch"]))
        self.assertLess(max(img.shape[:2]), min(self.a.shape[:2]))
        moved = icon(paper(), 566, 111)
        cv2.circle(moved, (240, 220), 13, (90, 210, 62), -1)
        found = locate(key,moved)
        self.assertEqual(found.get("reason"), "match")
        self.assertEqual((found["x"],found["y"]), (568,112))
        self.assertGreater(found["score"],.9)
        self.assertTrue(3<=found["radius"]<=14)
        json.dumps(found,allow_nan=False)

    def test_small_sensor_noise_and_large_frame(self):
        moved = icon(paper(),115,237)
        jitter = np.random.default_rng(19).integers(-3,4,moved.shape,dtype=np.int16)
        noisy = np.clip(moved.astype(np.int16)+jitter,0,255).astype(np.uint8)
        found = locate(self.d,noisy)
        self.assertEqual((found["x"],found["y"]),(117,238))
        # Exercise coarse search and native-pixel refinement at a noninteger scale.
        shape = (1057, 1939)
        before = icon(paper(shape), 411, 244)
        observed = icon(paper(shape), 1556, 610)
        got = locate(describe(before,411,244), observed)
        self.assertEqual((got["x"], got["y"]),(1556,610))
        self.reject(locate(describe(before,411,244), icon(observed,411,244)))

    def test_same_colour_unlabelled_target_expands_to_outer_edges(self):
        a,b = paper(),paper()
        for p,c in [(a,(125,130)),(b,(383,241))]:
            cv2.circle(p,c,37,(140,90,242),-1)
        got = locate(describe(a,125,130),b)
        self.assertEqual((got["x"], got["y"]),(383,241))

    def test_icon_displacement_vs_new_modal(self):
        a = np.full((200, 300, 3), (33,37,44), np.uint8)
        b = a.copy()
        cv2.circle(a,(75,66),35,(12,211,169),-1,cv2.LINE_AA)
        cv2.circle(b,(225,132),35,(12,211,169),-1,cv2.LINE_AA)
        p = locate(describe(a,75,66), b)
        self.assertEqual((p.get("x"),p.get("y")), (225,132))
        # Target still present, but a new dialog changes a separate area.
        modal = cv2.rectangle(self.a.copy(),(350,180),(440,270),(202,189,134),-1)
        self.assertEqual(locate(self.d, modal), {"reason":"context-changed"})

    def test_duplicate_faint_recolour_and_missing(self):
        duplicate = icon(self.a.copy(),400,200)
        self.assertEqual(locate(self.d, duplicate),{"reason":"ambiguous"})
        self.reject(locate(self.d,icon(self.a.copy(),350,200,(210,194,36))))
        self.reject(locate(self.d,icon(paper(),240,220,(50,10,210))))
        self.reject(locate(self.d,paper()))
        self.reject(locate(self.d,cv2.resize(self.a,(668,380))))

    def test_changed_surface_and_occlusion(self):
        foreign = icon(np.full_like(self.a,(150,90,31)),240,220)
        # The old anchor survives byte for byte in both new screens.
        foreign[180:260,200:280] = self.a[180:260,200:280]
        self.assertEqual(locate(self.d, foreign),{"reason":"context-changed"})
        modal = self.a.copy()
        cv2.rectangle(modal,(350,85),(645,290),(202,189,134),-1)
        self.assertEqual(locate(self.d, modal),{"reason":"context-changed"})
        self.reject(locate(self.d, cv2.rectangle(self.a.copy(), (233,204),(254,231),(90,60,160),-1)))

    def test_border_blank_and_stripe(self):
        self.assertIsNone(describe(paper(), 300, 175))
        self.assertIsNone(describe(paper(), 300, 30))
        self.assertIsNone(describe(self.a, 1, 99))
        self.assertIsNone(describe(self.a, 180, 220))
        for invalid in (-1,True,672,1.0):
            with self.assertRaises(ValueError):
                describe(self.a,invalid,30)

    def test_malformed_descriptors_abstain(self):
        for d in (None, [], {}, {**self.d, "patch":"!?"}, {**self.d,"anchor":[True,-1]},
                  {**self.d,"context":"A"*1024}, {**self.d, "shape":[100000,2000]},
                  {**self.d,"patch":base64.b64encode(png(self.a)).decode("ascii")}):
            self.reject(locate(d,self.a))

    def test_effect_changes_are_not_a_business_verdict(self):
        self.assertFalse(effect(self.a,self.a,240,220)["changed"])
        noise = self.a.copy()
        noise[220,240] = 255
        self.assertFalse(effect(self.a,noise,240,220)["changed"])
        changed = icon(self.a.copy(),240,220,(30,116,231))
        self.assertTrue(effect(self.a,changed,240,220)["local"])
        distant = effect(self.a,changed,572,123)
        self.assertTrue(distant["changed"])
        self.assertFalse(distant["local"])
        self.assertFalse(effect(self.a,np.zeros_like(self.a),240,220)["local"])
        self.assertFalse(effect(self.a,self.a[:100],240,220)["local"])

    def test_near_flag_accepts_transitions_but_not_distant_animation(self):
        nearby = icon(self.a.copy(),240,220,(30,116,231))
        distant = icon(self.a.copy(),572,123)
        transition = np.zeros_like(self.a)
        for after, expected in (
            (self.a, (False,False,False)),
            (self.a[:100], (False,False,False)),
            (nearby, (True,True,True)),
            (distant, (True,False,False)),
            (transition, (True,True,False)),
        ):
            signal = effect(self.a,after,240,220)
            self.assertEqual((signal["changed"],signal["near"],signal["local"]),expected)
            json.dumps(signal, allow_nan=False)


if __name__=="__main__":
    unittest.main()
