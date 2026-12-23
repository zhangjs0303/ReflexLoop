"""Explicit, time-limited macOS observation. Frames travel only on a child pipe."""

from __future__ import annotations

import hashlib
import json
import os
import re
import stat
import struct
import subprocess
import sys
import tempfile
import time
import uuid
from dataclasses import dataclass
from pathlib import Path

from .motor_cli import MAX_LINE, decode, emit

_APP = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{1,159}")
_EXIT_ERRORS = {
    2: "invalid-options",
    3: "screen-permission-required",
    4: "mouse-permission-required",
    5: "window-changed-or-unavailable",
    6: "capture-unavailable",
    7: "observer-disconnected",
}
# Human diagnostics only. Machine clients receive the original reason codes.
_REASONS = {
    "cold": "还没有可供参考的图案",
    "ambiguous": "画面有多个相似位置，无法唯一定位",
    "self-match-failed": "从原图中无法找回同一落点",
    "weak": "落点附近缺少可辨认的图案",
    "ambiguous-or-weak": "图案不够清晰或有多个相似位置",
    "no-match": "未找到足够相似的图案",
    "context-changed": "周围画面变化较大",
    "geometry-changed": "画面尺寸发生变化",
    "competing-actions": "已有图案指向不同位置",
    "remote-only": "只有远离落点的区域发生变化",
    "no-effect": "点击前后未检测到明显变化",
    "visual-only": "保留了视觉样本，任务结果未核验",
    "rejected": "独立验收未通过",
    "verified": "独立验收通过",
}


def note(message):
    print(message, file=sys.stderr, flush=True)


def _compile_helper(source, target):
    with tempfile.TemporaryDirectory(dir=target.parent) as temporary:
        binary = Path(temporary) / "observer"
        try:
            process = subprocess.run(
                ["/usr/bin/swiftc", "-O", source, "-o", binary],
                check=False,
                stdin=subprocess.DEVNULL,
                timeout=120,
            )
        except subprocess.TimeoutExpired:
            raise RuntimeError("swift-compile-timeout") from None
        if process.returncode:
            raise RuntimeError("requires-swift-and-macos-14-2")
        binary.chmod(0o700)
        os.replace(binary, target)


def _helper():
    if sys.platform != "darwin":
        raise RuntimeError("macos-required-use-motor-serve-on-other-platforms")

    # Keep a stable executable between launches for macOS permission handling.
    source = Path(__file__).with_name("WindowObserver.swift")
    key = hashlib.sha256(source.read_bytes()).hexdigest()[:20]
    home = Path.home() / ".reflexloop"
    for folder in (home, home / "bin"):
        folder.mkdir(mode=0o700, exist_ok=True)
        info = folder.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o022:
            raise RuntimeError("unsafe-helper-directory")

    target = home / "bin" / ("window-" + key)
    if not target.exists():
        _compile_helper(source, target)
    info = target.lstat()
    private_file = stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and info.st_nlink == 1
    if not private_file or info.st_mode & 0o077 or not os.access(target, os.X_OK):
        raise RuntimeError("unsafe-helper")
    return target


def _ask(tool, flag):
    try:
        result = subprocess.run(
            [tool, flag],
            check=False,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            timeout=20,
        )
    except subprocess.TimeoutExpired:
        raise RuntimeError("observer-timeout") from None
    if result.returncode:
        raise RuntimeError(_EXIT_ERRORS.get(result.returncode, "observer-error"))
    return json.loads(result.stdout)


def _windows(tool):
    return [
        window
        for window in _ask(tool, "--list")
        if _APP.fullmatch(window["app"])
        and window["owner"].isprintable()
        and window["id"] > 0
        and window["pid"] > 0
    ]


# Keep these fields and timing bounds in sync with WindowObserver.swift.
_COMMON_NUMBERS = {"window", "pid", "width", "height", "before_ms"}
_CLICK_NUMBERS = _COMMON_NUMBERS | {"x", "y", "down_ms", "after_ms"}
_PREVIEW_FIELDS = _COMMON_NUMBERS | {"app", "peek"}
_CLICK_FIELDS = _CLICK_NUMBERS | {"app", "before", "after"}


def _check_fields(packet):
    if type(packet) is not dict or packet.keys() not in (_PREVIEW_FIELDS, _CLICK_FIELDS):
        raise ValueError("invalid-window-event")
    numbers = _COMMON_NUMBERS if "peek" in packet else _CLICK_NUMBERS
    # JSON true and false are never valid pixel positions or identifiers.
    if any(type(packet[key]) is not int for key in numbers):
        raise ValueError("window-identity-changed")


def _image(value, size):
    png = decode(value)
    if len(png) < 24 or struct.unpack_from(">II", png, 16) != size:
        raise ValueError("wrong-pixel-scale")
    return png


class WindowFeed:
    """Validate scope, pixel geometry and chronology before opening each image."""

    def __init__(self, memory, selection):
        self.memory = memory
        self.window = selection["id"]
        self.app = selection["app"]
        self.pid = selection["pid"]
        self.size = None
        self.episode = uuid.uuid4().hex
        self.last_ms = -1
        self.last_prediction_ms = None

    def accept(self, packet):
        _check_fields(packet)
        identity = (packet["window"], packet["pid"], packet["app"])
        if identity != (self.window, self.pid, self.app):
            raise ValueError("window-identity-changed")

        width, height = packet["width"], packet["height"]
        size = (width, height)
        if not (96 <= width <= 1920 and 96 <= height <= 1200):
            raise ValueError("geometry-or-time-changed")
        # A preview can be the same snapshot used in the next click packet.
        if self.size not in (None, size) or packet["before_ms"] < max(0, self.last_ms):
            raise ValueError("geometry-or-time-changed")

        if "peek" in packet:
            decision = self.memory.predict(_image(packet["peek"], size))
            self.last_prediction_ms = time.monotonic_ns() // 1_000_000
            self.last_ms = packet["before_ms"]
            event = dict(event="prediction", width=width, height=height, **decision)
        else:
            event = self._observe_click(packet, size)
            self.last_ms = packet["after_ms"]
        self.size = size
        return event

    def _observe_click(self, packet, size):
        width, height = size
        x, y = packet["x"], packet["y"]
        down = packet["down_ms"]
        frame_age = down - packet["before_ms"]
        settling_time = packet["after_ms"] - down
        if not (0 < frame_age <= 245 and 120 <= settling_time <= 2000):
            raise ValueError("unpaired-click")
        if not (0 <= x < width and 0 <= y < height):
            raise ValueError("unpaired-click")

        # A prediction that completed while the click was queued is retrospective.
        if self.last_prediction_ms is None or self.last_prediction_ms >= down:
            self.memory.cancel_prediction()
        self.last_prediction_ms = None
        result = self.memory.observe(
            before=_image(packet["before"], size),
            after=_image(packet["after"], size),
            x=x,
            y=y,
            episode=self.episode,
            outcome="unknown",
        )
        return dict(event="observation", **result)


@dataclass
class _Progress:
    paired: int = 0
    kept: int = 0
    correct: int = 0
    attempts: int = 0
    last_abstention: str | None = None

    def update(self, event, as_json):
        if as_json:
            emit(event)
        if event["event"] == "prediction":
            if not as_json:
                self._show_prediction(event)
            return

        self.paired += 1
        self.kept += int(event["learned"])
        self.attempts += int(event["matched"] is not None)
        self.correct += int(event["matched"] is True)
        if not as_json:
            detail = _REASONS.get(event["reason"], "无法确认样本质量")
            if not event["learned"]:
                detail = "本次未保留，" + detail
            note(
                f"  已配对 {self.paired} 次  ·  保留 {self.kept} 次  ·  提前命中 {self.correct}/{self.attempts}  ·  {detail}"
            )

    def _show_prediction(self, event):
        if "x" in event:
            self.last_abstention = None
            label = "影子预测" if event["kind"] == "shadow" else "位置建议"
            note(f"  {label}  图内 ({event['x']}, {event['y']})")
        elif event["reason"] != self.last_abstention:
            self.last_abstention = event["reason"]
            note("  暂不预测，" + _REASONS.get(event["reason"], "当前证据不足"))

    def finish(self, total, as_json):
        if as_json:
            emit(
                {
                    "event": "summary",
                    "paired": self.paired,
                    "kept": self.kept,
                    "correct": self.correct,
                    "attempts": self.attempts,
                    "total": total,
                }
            )
            return
        note(
            f"本次配对 {self.paired} 次，保留 {self.kept} 次，提前命中 {self.correct}/{self.attempts}。累计图案 {total['patterns']} 个。"
        )
        if not self.paired:
            note(
                "没有配对成功。检查前台与遮挡、原生鼠标事件和点击间隔。仅用 DOM 或 AX 操作时请改用 Agent 接口。"
            )


def _packets(stream):
    from .motor_store import unique_object

    while raw := stream.readline(MAX_LINE + 1):
        if len(raw) > MAX_LINE or not raw.endswith(b"\n"):
            raise ValueError("invalid-window-packet")
        yield json.loads(raw, object_pairs_hook=unique_object)


def _stop(child):
    if child.poll() is None:
        child.terminate()
        try:
            child.wait(timeout=2)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait()


def _consume(tool, args, selection, mem):
    feed = WindowFeed(mem, selection)
    progress = _Progress()
    argv = [
        tool,
        "--window",
        str(selection["id"]),
        "--app",
        selection["app"],
        "--seconds",
        str(args.seconds),
        "--peek",
    ]
    note(
        f"观察 {selection['app']}  窗口 {selection['id']}  最长 {args.seconds} 秒。请让目标窗口置前且无遮挡。Ctrl+C 停止。"
    )
    note("只观察左键单击。同一窗口内人工和代理的点击无法区分。不会接管输入。")
    with subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE) as child:
        try:
            for packet in _packets(child.stdout):
                progress.update(feed.accept(packet), args.json)
            code = child.wait(timeout=3)
            if code:
                raise RuntimeError(_EXIT_ERRORS.get(code, "observer-stopped"))
        except subprocess.TimeoutExpired:
            raise RuntimeError("observer-timeout") from None
        finally:
            _stop(child)
            progress.finish(mem.status(), args.json)
    return 0


def _check_watch_options(args):
    if not 1 <= args.seconds <= 3600:
        raise ValueError("seconds-out-of-range")
    if bool(args.app) != (args.window is not None):
        raise ValueError("need-window-and-app-together")
    if args.window is None and (args.json or not sys.stdin.isatty()):
        raise ValueError("select-window-and-app-explicitly")
    if args.app and (not _APP.fullmatch(args.app) or not 0 < args.window < 2**32):
        raise ValueError("invalid-window-or-app")


def _select_window(options, window_id, app):
    if window_id is None:
        if not options:
            raise ValueError("no-visible-window")
        for row in options:
            note(
                f"  {row['id']:>7}    {row['owner']}  {row['width']} × {row['height']}    {row['app']}"
            )
        note("只选一个不含敏感信息的窗口。会在本机保存点击处小图和画面摘要。回车取消。")
        try:
            value = input("输入左侧窗口编号并回车开始观察  ").strip()
        except EOFError:
            return None
        if not value:
            return None
        window_id = int(value)
    chosen = [w for w in options if w["id"] == window_id and (not app or w["app"] == app)]
    if len(chosen) != 1:
        raise ValueError("window-missing-or-ambiguous")
    return chosen[0]


def native(args):
    if args.mode == "watch":
        _check_watch_options(args)
        from .motor import MotorMemory

    tool = _helper()
    flags = _ask(tool, "--check")
    if args.mode == "permissions":
        emit(flags)
        return 0

    screen_ok = flags.get("screen") is True
    needs_mouse = args.mode == "watch" and flags.get("mouse") is not True
    if not screen_ok or needs_mouse:
        note(
            "权限未就绪。可在系统设置 → 隐私与安全性中为启动程序开启屏幕录制与输入监控，再重新打开终端。"
        )
        note(
            f"屏幕录制 {flags.get('screen')}  ·  输入监控 {flags.get('mouse')}  ·  本机助手 {tool}"
        )
        return 3 if not screen_ok else 4

    options = _windows(tool)
    if args.mode == "windows":
        emit(options)
        return 0
    selected = _select_window(options, args.window, args.app)
    if selected is None:
        return 0
    goal = args.goal if args.goal is not None else "observe"
    with MotorMemory(app=selected["app"], goal=goal, store=args.store) as mem:
        return _consume(tool, args, selected, mem)
