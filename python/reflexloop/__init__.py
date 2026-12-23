"""Public interfaces. Resolve adapters only when a caller asks for one."""

from importlib import import_module
from importlib.metadata import version

__version__ = version("reflexloop-cu")

# Keep the pre-2.0 API, without loading the old workbenches at observer startup.
_CORE = {
    "reflexloop_fragments": ("FragmentMemory",),
    "reflexloop_checklist": ("Checklist", "View"),
    "reflexloop_practice": ("DesktopPractice",),
    "reflexloop_draft": ("DraftSession", "DeepSeekTarget", "check_deepseek"),
    "reflexloop_routine": ("DraftRoutine", "FieldAdvisor", "match_field_words"),
    "reflexloop_switch": (
        "SwitchSession",
        "PanelReservation",
        "RowSource",
        "ScreenSource",
        "DeepSeekScreens",
    ),
}
_MODULES = {name: module for module, names in _CORE.items() for name in names}
__all__ = tuple(_MODULES)
_MODULES.update(
    PixelChecklist="reflexloop_pixels",
    VisionWorker="reflexloop_pixels",
    ScreenshotTarget="reflexloop_pixel_harness",
    run_pixels="reflexloop_pixel_harness",
    practice_with_target="desktop_practice",
)


def __getattr__(name):
    if name == "MotorMemory":
        module = ".motor"
    elif name in _MODULES:
        module = "._internal.cue." + _MODULES[name]
    else:
        raise AttributeError(name)
    try:
        value = getattr(import_module(module, __name__), name)
    except ModuleNotFoundError as exc:
        if exc.name in ("cv2", "numpy"):
            raise ImportError("MotorMemory needs the motor extra") from exc
        if exc.name == "PIL":
            raise ImportError(
                "Pixel APIs require Pillow. Install the pixels extra or Pillow>=10."
            ) from exc
        raise
    globals()[name] = value
    return value


def __dir__():
    return sorted(set(globals()) | set(_MODULES) | {"MotorMemory"})
