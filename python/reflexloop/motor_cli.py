"""Local observation commands. The CLI never issues input."""

import base64
import binascii
import json
import sys
from pathlib import Path

# Allow two base64 PNGs and the envelope in an observation packet.
MAX_LINE = 34 * 1024 * 1024
MAX_BASE64 = 16 * 1024 * 1024
MAX_STDIN_PNG = 32 * 1024 * 1024
DEFAULT_STORE = Path.home() / ".reflexloop" / "motor"

_COMMANDS = {
    "demo": "offline self-check with a moving control",
    "windows": "list selectable window IDs, without titles",
    "permissions": "check Mac permissions without requesting them",
    "watch": "observe a single selected Mac window for a limited time",
    "serve": "local request/reply over private JSON lines on stdin/stdout",
    "predict": "one local prediction from a PNG on stdin",
    "status": "show counts, no pixels",
    "forget": "remove one app and goal's local memory",
}
_REQUEST_FIELDS = {
    "status": {"op"},
    "predict": {"op", "png"},
    "observe": {"op", "x", "y", "episode", "before", "after", "outcome"},
}


def setup(actions):
    motor = actions.add_parser("motor", help="watch an operator and make local shadow predictions")
    commands = motor.add_subparsers(dest="mode", required=True)
    for mode, description in _COMMANDS.items():
        command = commands.add_parser(mode, help=description)
        if mode in ("demo", "permissions", "windows"):
            continue
        command.add_argument("--app", required=mode != "watch")
        command.add_argument("--goal", required=mode != "watch")
        command.add_argument(
            "--store", type=Path, default=DEFAULT_STORE, help="private directory (0700)"
        )
        if mode == "watch":
            command.add_argument("--window", type=int, help="window ID paired with --app")
            command.add_argument("--seconds", type=int, default=180, help="1 to 3600 (default 180)")
            command.add_argument("--json", action="store_true", help="emit events as JSON lines")
        elif mode == "forget":
            command.add_argument("--confirm", action="store_true", required=True)


def decode(value):
    if not isinstance(value, str) or len(value) > MAX_BASE64:
        raise ValueError("image-limit")
    return base64.b64decode(value, validate=True)


def emit(obj):
    print(json.dumps(obj, ensure_ascii=False, allow_nan=False, separators=(",", ":")), flush=True)


def route(mem, request):
    """Allow exactly the public fields for each operation, before decoding any image."""
    if type(request) is not dict:
        raise ValueError("object-expected")
    operation = request.get("op")
    if not isinstance(operation, str) or request.keys() != _REQUEST_FIELDS.get(operation):
        raise ValueError("unknown-operation")
    if operation == "status":
        return mem.status()
    if operation == "predict":
        return mem.predict(decode(request["png"]))
    return mem.observe(
        before=decode(request["before"]),
        after=decode(request["after"]),
        x=request["x"],
        y=request["y"],
        episode=request["episode"],
        outcome=request["outcome"],
    )


def serve(mem):
    from .motor_store import unique_object

    if sys.stdin.isatty():
        raise ValueError("pipe-required")
    while raw := sys.stdin.buffer.readline(MAX_LINE + 1):
        # A truncated packet loses synchronization. A malformed but complete
        # packet can be discarded together with its outstanding prediction.
        if len(raw) > MAX_LINE or not raw.endswith(b"\n"):
            emit({"ok": False, "error": "invalid-framing"})
            return 2
        try:
            result = route(mem, json.loads(raw, object_pairs_hook=unique_object))
        except (ValueError, TypeError, binascii.Error, RecursionError):
            mem.cancel_prediction()
            emit({"ok": False, "error": "invalid-event"})
        else:
            emit({"ok": True, "result": result})
    return 0


def _demo_image(x, *, active=False, duplicate=False):
    import cv2
    import numpy as np

    canvas = np.full((360, 640, 3), 35, np.uint8)
    color = (55, 180, 220) if active else (195, 105, 10)
    for cx in [x, 520] if duplicate else [x]:
        cv2.circle(canvas, (cx, 180), 23, color, -1)
        cv2.line(canvas, (cx - 8, 180), (cx + 8, 180), (245, 242, 212), 4)
        cv2.line(canvas, (cx, 172), (cx, 188), (245, 242, 212), 4)
    return cv2.imencode(".png", canvas)[1].tobytes()


def demo():
    """Move a synthetic control and exercise the public API without using an app."""
    from .motor import MotorMemory

    with MotorMemory(app="offline", goal="toggle") as mem:
        records = []
        for episode, x in enumerate([122, 240, 320]):
            before = _demo_image(x)
            prediction = mem.predict(before)
            result = mem.observe(
                before=before,
                x=x,
                y=180,
                after=_demo_image(x, active=True),
                outcome="verified",
                episode=str(episode),
            )
            records.append([prediction["kind"], result["learned"]])
        moved = mem.predict(_demo_image(435))
        duplicate = mem.predict(_demo_image(150, duplicate=True))
        passed = (
            moved["kind"] == "suggestion"
            and abs(moved["x"] - 435) <= 2
            and abs(moved["y"] - 180) <= 2
            and duplicate["kind"] == "abstain"
        )
        emit(
            {
                "offline": True,
                "modelCalls": 0,
                "actualInput": 0,
                "passed": passed,
                "history": records,
                "shifted": moved,
                "ambiguous": duplicate,
                "status": mem.status(),
            }
        )
        return 0 if passed else 1


def _dispatch(args):
    # Keep the optional image stack out of CLI help and Mac permission checks.
    if args.mode in ("windows", "permissions", "watch"):
        from .motor_window import native

        return native(args)
    if args.mode == "demo":
        return demo()

    from .motor import MotorMemory

    with MotorMemory(app=args.app, goal=args.goal, store=args.store) as mem:
        if args.mode == "serve":
            return serve(mem)
        if args.mode == "predict":
            if sys.stdin.isatty():
                raise ValueError("pipe-png-on-stdin")
            emit(mem.predict(sys.stdin.buffer.read(MAX_STDIN_PNG + 1)))
            return 0
        if args.mode == "forget":
            mem.forget()
        emit(mem.status())
        return 0


def _error_code(error):
    # A process error may contain an absolute path or sensitive request data.
    code = str(error)
    if len(code) <= 80 and code.isascii() and code.replace("-", "").isalnum():
        return code
    return "observer-unavailable"


def run(args, parser):
    try:
        return _dispatch(args)
    except ImportError:
        parser.error("Install reflexloop-cu[motor] with NumPy and opencv-python-headless")
    except KeyboardInterrupt:
        return 130
    except (OSError, RuntimeError, ValueError) as error:
        code = _error_code(error)
        if args.mode == "serve":
            emit({"ok": False, "error": code})
            return 2
        parser.error(code)
