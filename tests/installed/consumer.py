"""Exercise only the installed public Python surface in an empty virtualenv."""

import asyncio
import pathlib
import sys

import reflexloop as rl

assert pathlib.Path(rl.__file__).is_relative_to(sys.prefix)
assert "cv2" not in sys.modules and "numpy" not in sys.modules
assert not any(key.startswith("reflexloop._internal") for key in sys.modules)
assert all(callable(getattr(rl, name)) for name in rl.__all__)
assert rl.__version__ == sys.argv[1]
assert rl.FragmentMemory(["A", "B"]).lookup([]) == (None, "new", 0, 0)
try:
    _ = rl.MotorMemory
except ImportError as exc:
    assert "motor" in str(exc)
else:
    raise AssertionError("The base install should have no motor runtime dependency")
try:
    _ = rl.ScreenshotTarget
except ImportError as exc:
    assert "Pillow" in str(exc), exc
else:
    raise AssertionError("The base install should have no Pillow dependency")


async def unexpected(*args):
    raise AssertionError("opening a worker must not invoke an input or teacher")


async def check():
    async with rl.DraftSession(
        scope="consumer",
        authority=lambda: "test",
        reversible_draft=True,
        decide=unexpected,
        approve=unexpected,
    ):
        pass
    async with rl.SwitchSession(
        authority=lambda: "test",
        visit=lambda: 1,
        capture=unexpected,
        recognize=unexpected,
        read_state=unexpected,
        permit=unexpected,
        act=unexpected,
        exclusive_reversible=True,
    ):
        pass


asyncio.run(check())
