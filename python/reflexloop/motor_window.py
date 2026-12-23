"""Explicit, time-limited macOS observation. Frames travel only on a child pipe."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import stat
import struct
import subprocess
import sys
import tempfile
import time
import uuid

from .motor_cli import decode, emit, MAX_LINE

_APP = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{1,159}")
_KEYS = {"app","window","pid","width","height","before_ms"}
_ACTION = {"down_ms","after_ms","x","y","before","after"}
_ERRORS = {2:"invalid-options", 3:"screen-permission-required", 4:"mouse-permission-required",
           5:"window-changed-or-unavailable", 6:"capture-unavailable", 7:"observer-disconnected"}


def note(s):
    print(s,file=sys.stderr,flush=True)


def _helper():
    if sys.platform != "darwin":
        raise RuntimeError("macos-required-use-motor-serve-on-other-platforms")
    source = Path(__file__).with_name("WindowObserver.swift")
    # Keep a stable executable between launches for macOS permission handling.
    key = hashlib.sha256(source.read_bytes()).hexdigest()[:20]
    home = Path.home()/".reflexloop"
    for folder in (home, home/"bin"):
        folder.mkdir(mode=0o700,exist_ok=True)
        s = folder.lstat()
        if not stat.S_ISDIR(s.st_mode) or s.st_uid != os.getuid() or s.st_mode & 0o022:
            raise RuntimeError("unsafe-helper-directory")
    target = home/"bin"/("window-"+key)
    if not target.exists():
        with tempfile.TemporaryDirectory(dir=target.parent) as temporary:
            binary = Path(temporary)/"observer"
            try:
                proc = subprocess.run(["/usr/bin/swiftc","-O",source,"-o",binary],
                                     stdin=subprocess.DEVNULL,timeout=120)
            except subprocess.TimeoutExpired:
                raise RuntimeError("swift-compile-timeout") from None
            if proc.returncode:
                raise RuntimeError("requires-swift-and-macos-14-2")
            binary.chmod(0o700)
            os.replace(binary,target)
    s = target.lstat()
    if (not stat.S_ISREG(s.st_mode) or s.st_uid != os.getuid() or s.st_nlink != 1
            or s.st_mode & 0o077 or not os.access(target,os.X_OK)):
        raise RuntimeError("unsafe-helper")
    return target


def _ask(tool, flag):
    try:
        res = subprocess.run([tool,flag],stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,timeout=20)
    except subprocess.TimeoutExpired:
        raise RuntimeError("observer-timeout") from None
    if res.returncode:
        raise RuntimeError(_ERRORS.get(res.returncode,"observer-error"))
    return json.loads(res.stdout)


def _windows(tool):
    items = _ask(tool,"--list")
    return [w for w in items if _APP.fullmatch(w["app"]) and w["owner"].isprintable()
            and w["id"] > 0 and w["pid"] > 0]


class WindowFeed:
    """Validate scope, pixel geometry and chronology *before* opening each image."""
    def __init__(self, memory, selection):
        self.memory = memory
        self.window = selection["id"]
        self.app = selection["app"]
        self.pid = selection["pid"]
        self.size = None
        self.episode = uuid.uuid4().hex
        self.last_ms = -1
        self.last_prediction_ms = None

    def accept(self, e):
        if type(e) is not dict or e.keys() not in (_KEYS | {"peek"}, _KEYS | _ACTION):
            raise ValueError("invalid-window-event")
        peek = "peek" in e
        numeric = ("window","pid","width","height","before_ms") + (() if peek else ("x","y","down_ms","after_ms"))
        if (any(type(e[k]) is not int for k in numeric)
                or (e["window"],e["pid"],e["app"]) != (self.window,self.pid,self.app)):
            raise ValueError("window-identity-changed")
        size = (w,h) = (e["width"],e["height"])
        start = e["before_ms"]
        if (not 96 <= w <= 1920 or not 96 <= h <= 1200
                or self.size not in (None, size) or start < self.last_ms or start < 0):
            raise ValueError("geometry-or-time-changed")
        def image(key):
            png = decode(e[key])
            if len(png) < 24 or struct.unpack_from(">II",png,16) != size:
                raise ValueError("wrong-pixel-scale")
            return png
        if peek:
            decision = self.memory.predict(image("peek"))
            self.last_ms = start
            self.last_prediction_ms = time.monotonic_ns() // 1_000_000
            self.size = size
            return dict(event="prediction",width=w,height=h,**decision)
        down,end = e["down_ms"],e["after_ms"]
        if not (0 < down-start <= 245 and 120 <= end-down <= 2000 and 0 <= e["x"] < w and 0 <= e["y"] < h):
            raise ValueError("unpaired-click")
        # A stable snapshot can also be the last image before mouse down.
        # Never credit a prediction that finished while a click was already queued.
        if self.last_prediction_ms is None or self.last_prediction_ms >= down:
            self.memory.cancel_prediction()
        self.last_prediction_ms = None
        result = self.memory.observe(before=image("before"),after=image("after"),
                                     x=e["x"],y=e["y"],episode=self.episode,outcome="unknown")
        self.size = size
        self.last_ms = end
        return dict(event="observation", **result)


def _consume(tool,args,selection,mem):
    from .motor import _unique
    feed = WindowFeed(mem,selection)
    argv = [tool,"--window",str(selection["id"]),"--app",selection["app"],"--seconds",str(args.seconds),"--peek"]
    seen = kept = correct = attempts = 0
    note(f'观察 {selection["app"]}  窗口 {selection["id"]}  最长 {args.seconds} 秒。请让目标窗口置前且无遮挡。Ctrl+C 停止。')
    note('只观察左键单击。同一窗口内人工和代理的点击无法区分。不会接管输入。')
    with subprocess.Popen(argv,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE) as child:
        try:
            while True:
                raw = child.stdout.readline(MAX_LINE+1)
                if not raw:
                    break
                if len(raw)>MAX_LINE or not raw.endswith(b"\n"):
                    raise ValueError("invalid-window-packet")
                event = feed.accept(json.loads(raw,object_pairs_hook=_unique))
                if args.json:
                    emit(event)
                if event["event"]=="prediction":
                    if not args.json and "x" in event:
                        note(f'  提前预测  图内 ({event["x"]}, {event["y"]})  ·  {event["kind"]}')
                else:
                    seen += 1
                    kept += int(event["learned"])
                    attempts += int(event["matched"] is not None)
                    correct += int(event["matched"] is True)
                    if not args.json:
                        note(f'  已配对 {seen} 次  ·  保留 {kept} 次  ·  提前命中 {correct}/{attempts}  ·  {event["reason"]}')
            code = child.wait(timeout=3)
            if code:
                raise RuntimeError(_ERRORS.get(code,"observer-stopped"))
        finally:
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()
            report = dict(event="summary",paired=seen,kept=kept,correct=correct,attempts=attempts,total=mem.status())
            if args.json:
                emit(report)
            else:
                note(f'本次配对 {seen} 次，保留 {kept} 次，提前命中 {correct}/{attempts}。累计图案 {report["total"]["patterns"]} 个。')
                if not seen:
                    note("没有配对成功。检查前台与遮挡、原生鼠标事件和点击间隔。仅用 DOM 或 AX 操作时请改用 Agent 接口。")
    return 0


def native(args):
    if args.mode == "watch":
        if not 1 <= args.seconds <= 3600:
            raise ValueError("seconds-out-of-range")
        if bool(args.app) != (args.window is not None):
            raise ValueError("need-window-and-app-together")
        if args.window is None and (args.json or not sys.stdin.isatty()):
            raise ValueError("select-window-and-app-explicitly")
        if args.app and (not _APP.fullmatch(args.app) or not 0 < args.window < 2**32):
            raise ValueError("invalid-window-or-app")
        from .motor import MotorMemory
    tool = _helper()
    flags = _ask(tool,"--check")
    if args.mode == "permissions":
        emit(flags)
        return 0
    if flags.get("screen") is not True or (args.mode=="watch" and flags.get("mouse") is not True):
        note("权限未就绪。可在系统设置 → 隐私与安全性中为启动程序开启屏幕录制与输入监控，再重新打开终端。")
        note(f'屏幕录制 {flags.get("screen")}  ·  输入监控 {flags.get("mouse")}  ·  本机助手 {tool}')
        return 3 if flags.get("screen") is not True else 4
    options = _windows(tool)
    if args.mode == "windows":
        emit(options)
        return 0
    if args.window is None:
        if not options:
            raise ValueError("no-visible-window")
        for row in options:
            note(f'  {row["id"]:>7}    {row["owner"]}  {row["width"]} × {row["height"]}    {row["app"]}')
        note("只选一个不含敏感信息的窗口。会在本机保存点击处小图和画面摘要。回车取消。")
        try:
            value = input("输入左侧窗口编号并回车开始观察  ").strip()
        except EOFError:
            return 0
        if not value:
            return 0
        args.window = int(value)
    chosen = [w for w in options if w["id"]==args.window and (not args.app or w["app"]==args.app)]
    if len(chosen)!=1:
        raise ValueError("window-missing-or-ambiguous")
    args.goal = args.goal if args.goal is not None else "observe"
    with MotorMemory(app=chosen[0]["app"],goal=args.goal,store=args.store) as mem:
        return _consume(tool,args,chosen[0],mem)
