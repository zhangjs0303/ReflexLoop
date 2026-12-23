"""Explicit local observer. No command in this module can issue input."""
import argparse
import base64
import binascii
import json
from pathlib import Path
import sys

MAX_LINE = 34 * 1024 * 1024
DEFAULT_STORE = Path.home() / ".reflexloop" / "motor"


def setup(actions):
    motor = actions.add_parser("motor", help="watch an operator and make local shadow predictions")
    subs = motor.add_subparsers(dest="mode",required=True)
    for k,desc in (("demo","offline self-check with a moving control"),
                   ("windows","list selectable window IDs, without titles"),
                   ("permissions","check Mac permissions without requesting them"),
                   ("watch","observe a single selected Mac window for a limited time"),
                   ("serve","local request/reply over private JSON lines on stdin/stdout"),
                   ("predict","one local prediction from a PNG on stdin"),
                   ("status","show counts, no pixels"),("forget","remove one app and goal's local memory")):
        a=subs.add_parser(k,help=desc)
        if k in ("demo","permissions","windows"):
            continue
        for name in ("app","goal"):
            a.add_argument("--"+name,required=k!="watch")
        a.add_argument("--store",type=Path,default=DEFAULT_STORE,help="private directory (0700)")
        if k=="watch":
            a.add_argument("--window",type=int)
            a.add_argument("--seconds",type=int,default=180,choices=None)
            a.add_argument("--json",action="store_true")
        if k=="forget":
            a.add_argument("--confirm",action="store_true",required=True)


def decode(s):
    if not isinstance(s,str) or len(s)>16*1024*1024:
        raise ValueError("image-limit")
    return base64.b64decode(s,validate=True)


def emit(obj):
    print(json.dumps(obj,ensure_ascii=False,allow_nan=False,separators=(",",":")),flush=True)


def route(mem,r):
    if type(r) is not dict:
        raise ValueError("object-expected")
    if r.get("op")=="predict" and set(r)=={"op","png"}:
        return mem.predict(decode(r["png"]))
    if r.get("op")=="status" and len(r)==1:
        return mem.status()
    if r.get("op")=="observe" and set(r)=={"op","x","y","episode","before","after","outcome"}:
        return mem.observe(before=decode(r["before"]),after=decode(r["after"]),x=r["x"],y=r["y"],
                           episode=r["episode"],outcome=r["outcome"])
    raise ValueError("unknown-operation")


def serve(mem):
    from .motor import _unique
    if sys.stdin.isatty():
        raise ValueError("pipe-required")
    while True:
        raw=sys.stdin.buffer.readline(MAX_LINE+1)
        if not raw:
            return 0
        if len(raw)>MAX_LINE or not raw.endswith(b"\n"):
            emit(dict(ok=False,error="invalid-framing"))
            return 2
        try:
            result=route(mem,json.loads(raw,object_pairs_hook=_unique))
        except (ValueError,TypeError,binascii.Error,RecursionError):
            mem.cancel_prediction()
            emit(dict(ok=False,error="invalid-event"))
        else:
            emit(dict(ok=True,result=result))


def demo():
    """Move a synthetic control and exercise the public API without using an app."""
    from .motor import MotorMemory
    import cv2
    import numpy as np
    def image(x, active=False, duplicate=False):
        a=np.full((360,640,3),35,np.uint8)
        for cx in ([x,520] if duplicate else [x]):
            cv2.circle(a,(cx,180),23,(55,180,220) if active else (195,105,10),-1)
            cv2.line(a,(cx-8,180),(cx+8,180),(245,242,212),4)
            cv2.line(a,(cx,172),(cx,188),(245,242,212),4)
        return cv2.imencode(".png",a)[1].tobytes()
    with MotorMemory(app="offline",goal="toggle") as mem:
        records=[]
        for i,x in enumerate([122,240,320]):
            before=image(x)
            pred=mem.predict(before)
            result=mem.observe(before=before,x=x,y=180,after=image(x,True),
                               outcome="verified",episode=str(i))
            records.append([pred["kind"],result["learned"]])
        moved=mem.predict(image(435))
        duplicate=mem.predict(image(150,duplicate=True))
        passed=(moved["kind"]=="suggestion" and abs(moved["x"]-435)<=2 and abs(moved["y"]-180)<=2
                and duplicate["kind"]=="abstain")
        emit(dict(offline=True,modelCalls=0,actualInput=0,passed=passed,history=records,
                  shifted=moved,ambiguous=duplicate,status=mem.status()))
        return 0 if passed else 1


def run(args,parser):
    try:
        if args.mode in ("windows","permissions","watch"):
            from .motor_window import native
            return native(args)
        if args.mode=="demo":
            return demo()
        from .motor import MotorMemory
        with MotorMemory(app=args.app,goal=args.goal,store=args.store) as mem:
            if args.mode=="serve":
                return serve(mem)
            if args.mode=="predict":
                if sys.stdin.isatty():
                    raise ValueError("pipe-png-on-stdin")
                emit(mem.predict(sys.stdin.buffer.read(32*1024*1024+1)))
                return 0
            if args.mode=="forget":
                mem.forget()
            emit(mem.status())
            return 0
    except ImportError:
        parser.error("Install reflexloop-cu[motor] with NumPy and opencv-python-headless")
    except KeyboardInterrupt:
        return 130
    except (OSError,RuntimeError,ValueError) as e:
        code=str(e)
        if not code.isascii() or not code.replace("-","").isalnum() or len(code)>80:
            code="observer-unavailable"
        if args.mode=="serve":
            emit(dict(ok=False,error=code))
            return 2
        parser.error(code)
