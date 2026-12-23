# 单窗口旁观 · Single-window observation

已有 Agent 能点某个窗口时，ReflexLoop 可以在旁边看。指定**哪个窗口、这轮要学什么、观察多久**即可。按钮的位置取自操作者自己的单击。旁观器没有发送输入的接口。

**先准备一个没有敏感内容的独占练习窗口。** 窗口里的账号、私信、验证码和支付信息无法自动脱敏。开始前关掉这些页面，避免打开它们，必要时先按 Ctrl+C。目标应用自身的页面切换仍在同一个观察范围内。请只观察你有权记录的操作。

## 第一次使用

需要 macOS 14.2 或更新版本、含 ScreenCaptureKit SDK 的 Swift 工具链和 ReflexLoop 的 `motor` 依赖。在仓库根目录安装并预检权限。

```sh
python3 -m pip install '.[motor]'
reflexloop motor permissions
reflexloop motor windows
```

`permissions` 预检屏幕录制与输入监控。助手不主动申请权限。若系统尚未授权，按实际使用的终端或启动器在 macOS「隐私与安全性」中设置。窗口列表需要屏幕录制权限，只显示应用名、bundle ID、进程号、窗口号和大小。多个同名窗口难以区分时，先收起其余窗口。

最简单的方式是在终端执行 `reflexloop motor watch`，按提示选择一个窗口即可。直接回车可取消。默认观察 180 秒，目标名为 `observe`。Python 宿主会把点击附近的小图和画面摘要保存在本机 `~/.reflexloop/motor`，请将它们视作私密数据。

给每类目标单独取一个不含私人信息的短名称，可以避免把不同目的的动作混在一起。用以下命令明确指定范围时，将窗口号和 bundle ID 换成列表中同一行的实际值。

```sh
reflexloop motor watch --window 123 --app org.example.sample --goal practice --seconds 90
```

1. 让目标窗口在前台，整窗放在一块显示器内，不要被终端或浮层遮挡。观察期间不要移动或缩放窗口。
2. 只让一个操作者使用鼠标。让 Agent 正常完成几次可撤销的动作，在画面稳定后分开单击。人手与 Agent 的点击无法可靠区分。
3. 等待限时结束或按 Ctrl+C。查看记忆统计，或在不再需要时清空这一目标的本地记忆。

```sh
reflexloop motor status --app org.example.sample --goal practice
reflexloop motor forget --app org.example.sample --goal practice --confirm
```

## 为什么有时看不到样本

如果配对数在增加但保留数是零，先按[样本诊断说明](motor.md#第一条样本为什么没留下)查看原因。

- `waiting-for-window` 或 `paused` 表示助手正在等待可见的指定窗口。切走前台、遮挡或权限丢失会中断采集。窗口归属、位置或尺寸变化可能要求重新选择。
- `observing` 表示助手正在采样。它只接受目标进程收到的独立左键单击。拖动、连击、长按、修饰键、过期事件和不稳定画面会被丢弃。通过 DOM、无障碍操作或其他接口直接执行的动作可能没有鼠标事件。
- 观察到一次变化只能说明点击前后的画面不同。动画、弹窗和无关刷新也会引起变化。旁观样本缺少独立的任务验收，无法单独获得执行权限。若要核对任务是否真的完成，请让操作者用协作接口提供独立的结果信号。

## Adapter contract

For an operator who already controls a foreground window, select the window ID and bundle ID from the same row, set a non-sensitive goal label, and run the commands above. Use one operator at a time. Keep all private content out of the selected window throughout the session. Stop with Ctrl+C or let the timer expire. Passive observations do not establish task success or identify the source of a click.

The native helper uses a desktop-independent ScreenCaptureKit filter for one window. It inspects front-to-back window metadata to reject occlusion. A process-scoped, listen-only mouse tap observes left-button down and up events and cancels on drag. It does not read keystrokes, inject input, record audio, start a persistent service or write frames to disk. The Python host retains cropped image patches and scene descriptors in `~/.reflexloop/motor` by default. Treat those as private data.

Use the Python CLI for normal operation. These flags describe the private Swift transport for maintainers.

| Native flags | Response |
|---|---|
| `--self-test` | Synthetic in-memory geometry, visibility, gesture and timing checks. No permissions or live windows. |
| `--check` | JSON object with `screen` and `mouse` preflight results. A positive preflight cannot guarantee event delivery. |
| `--list` | Array of `id, owner, app, pid, width, height`. Width and height are logical window dimensions. Titles are omitted. |
| `--window ID --app BUNDLE --seconds N [--peek]` | Private local pipe only. N is 1–3600. One JSON object per line, at most 32 MiB. Do not log or redirect this stream. |

All records include `window, app, pid, width, height, before_ms`. Dimensions now refer to the transmitted PNG, with each side at least 96 pixels and a maximum size of 1920 × 1200. Coordinates are zero-based image pixels measured from the top left. Times are monotonic milliseconds.

- A preview adds `peek` containing a base64 PNG. The optional preview sends the first stable view and changed stable views at most once per second. A new interval can start after a click or focus change.
- A click adds `before, after` as base64 PNGs and `x, y, down_ms, after_ms`. Frame timestamps use Dispatch uptime. The event timestamp must be no more than 140 ms behind that clock. An agent that injects stale events or uses a different clock may yield no pairs. Count a prediction as prospective only when its computation finished before `down_ms` on a compatible clock and the observed input matches.
- Stable pairs are sampled roughly 100 ms apart. Pre-click frames must be fresh. The last frame must precede the click by at most 245 ms. The button can stay down for at most 450 ms. The post-click pair starts at least 120 ms after release and finishes after the double-click interval, with a 400 ms minimum. The observer abandons unsettled actions after two seconds. A small preview measures visual stability and applies a stricter check around the click. These heuristics can miss quick actions or tolerate incidental changes.

Native exit codes are 0 for completion, 2 for arguments, 3 for screen access, 4 for the mouse listener, 5 for the target window, 6 for runtime or timeout errors and 7 for the parent pipe. Test the adapter offline from the repository root with `python3 -B tests/motor/test_window_observer.py -v`. The tests never enumerate windows or attempt live capture.
