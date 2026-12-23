"""ReflexLoop public interface. Importing it never starts a worker or provider."""
from importlib import import_module
from importlib.metadata import version

from ._internal.cue.reflexloop_fragments import FragmentMemory
from ._internal.cue.reflexloop_checklist import Checklist, View
from ._internal.cue.reflexloop_practice import DesktopPractice
from ._internal.cue.reflexloop_draft import DraftSession, DeepSeekTarget, check_deepseek
from ._internal.cue.reflexloop_routine import DraftRoutine, FieldAdvisor, match_field_words
from ._internal.cue.reflexloop_switch import (
    SwitchSession, PanelReservation, RowSource, ScreenSource, DeepSeekScreens,
)

__version__ = version("reflexloop-cu")
__all__ = (
    "FragmentMemory", "Checklist", "View", "DesktopPractice", "DraftSession", "DeepSeekTarget",
    "check_deepseek", "DraftRoutine", "FieldAdvisor", "match_field_words",
    "SwitchSession", "PanelReservation", "RowSource", "ScreenSource", "DeepSeekScreens",
)

_PIXELS = {
    "PixelChecklist": "reflexloop_pixels",
    "VisionWorker": "reflexloop_pixels",
    "ScreenshotTarget": "reflexloop_pixel_harness",
    "run_pixels": "reflexloop_pixel_harness",
    "practice_with_target": "desktop_practice",
}


def __getattr__(name):
    """Keep the core and browser adapters usable without Pillow."""
    if name == "MotorMemory":
        try:
            from .motor import MotorMemory
            return MotorMemory
        except ModuleNotFoundError as e:
            raise ImportError("MotorMemory needs the motor extra") from e
    if name not in _PIXELS:
        raise AttributeError(name)
    try:
        module = import_module("._internal.cue." + _PIXELS[name], __name__)
    except ModuleNotFoundError as error:
        if error.name != "PIL":
            raise
        raise ImportError("Pixel APIs require Pillow. Install the pixels extra or Pillow>=10.") from error
    value = getattr(module, name)
    globals()[name] = value
    return value


def __dir__():
    return sorted(set(globals()) | set(_PIXELS) | {"MotorMemory"})
