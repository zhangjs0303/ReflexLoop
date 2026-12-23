# Python 换面板时如何少等一次识字 / Overlap OCR with panel checks

[English](#english) · [宿主接口 / Host contract](MUSCLE.md#python) · [查看录制画面 / Frames](../../samples/watch-panels.html)

[从任务表学习目标 / Learn which switch to operate](../rows/PYTHON-ROWS.md)

在 A 上学会开关，切到 B 开启 MUTE，再去 C 关闭 PINK。回 B 时要开的是 ECHO。保留的是标签和位置的关系，每次仍须重新读当前画面、目标和开关状态。

## 跑一次回放

macOS、Python 3.10+、Node 20+、Xcode Command Line Tools。在完整仓库根目录运行。第一条在稳定检查结束后开始识字，第二条允许两者并行。追加 `--trace` 输出逐步 JSON。

```sh
python3 -B tools/cue-choice/test/switch_replay.py
python3 -B tools/cue-choice/test/switch_replay.py --early
```

回放使用已有的合成 PNG、本机 Apple Vision、脚本教师和模拟点击。没有抓取桌面、移动鼠标或调用在线模型。目标来自录制的请求，测试宿主用预期落点和终态核对结果。任何不一致都会中止。

| 步骤 | 应当看到什么 |
| --- | --- |
| 1–3 | 两次反向切换，换一个标签复核。每步教师读两次。 |
| 4、6 | 初见 B、C。允许并行时，新布局的识字可与稳定检查重叠。 |
| 5、7 | 仍在当前面板。SOLO 已开启，第 5 步无需点击。 |
| 8、9 | 回到 B、A，换目标。核对现场画面，无需重新识字。 |
| 10 | C 看起来很像旧面板，局部有变化。停止并交回控制权。 |

每次回放请同时查看耗时与工作量。首次启动识字器可能较慢。回放不衡量在线教师提速。

| 字段 | 读法 |
| --- | --- |
| `OCR` / `reads` / `click` | 已完成的识字请求、脚本教师读图、模拟输入。低置信标签可能额外裁图。 |
| `shots` | 宿主取图次数，包含模拟输入前后检查。 |
| `prior` / `live` | Watch 采用的预读阶段帧数和正式检查帧数。预读可能含收到指令时还在途的帧。 |
| `post_ms` / `total_ms` | 从收到指令、从面板就绪到返回。总计包含模拟等待、通信、首次启动 Vision、验收，不含会话创建、切页与评分。指令到达前已停止时，前者显示短横线。 |

## 面板先到，任务稍后到

例如一个本地工具已打开预览面板，另一条队列稍后才送来任务。此时可以用闲置时间观察面板。预读需要事先获得看图授权，不能预先询问教师、申请点击或更新学习记录。

以下命令沿用同一回放。每次切页模拟等候 350 毫秒，和 `--early` 一起使用。第一条等指令才观察。第二条假设任务版本在切页时已知，第三条到收件时才取得版本。最后一条检查指令立即可用的情况。生产中不要增加人为等待。

```sh
python3 -B tools/cue-choice/test/switch_replay.py --early --arrival-ms 350
python3 -B tools/cue-choice/test/switch_replay.py --early --arrival-ms 350 --planned
python3 -B tools/cue-choice/test/switch_replay.py --early --arrival-ms 350 --observe
python3 -B tools/cue-choice/test/switch_replay.py --early --observe
```

| 当前条件 | 选择 |
| --- | --- |
| 已有明确目标 | 用 `set`。 |
| 已知任务版本，独立规划还要时间 | 用 `run_planned`。已有的并行模式就能覆盖观察等待。 |
| 新面板已授权，待收件时才有目标与版本 | 用 `run_on_arrival`。它不使用独占冻结凭证，仍要求宿主在实际输入前独占并同步核对。 |

```python
# The trusted producer stamps each instruction when it is created.
# await jobs.receive() -> {"text": "ECHO", "on": True, "revision": 42}
result = await session.run_on_arrival(
    jobs.receive, revision=jobs.current_revision, allow_local=True,
    max_frames=12, timeout_ms=15000, dispatch_within_ms=3000,
)
```

新访问只调用一次。任务必须由独立上游在产生时附上递增的整数版本。不要把旧消息重新标成当前版本。同步函数 `current_revision()` 必须返回实时有效版本。调用方应能取消收件，收到 None、无效消息或过期版本时停止。单独处理队列确认，收到消息不能代表操作成功。

预读最多 1–24 帧，默认 12 帧。总时限包括等待。派发时限从收件返回开始，计入未结束的截图与识字。Apple Vision 模式可另加 `early_layout=True`。任务到达后必须再取现场帧，复查访问号、原始图像摘要与版本。相邻采样间隔超过 250 毫秒则弃用更早的帧。稳定观察仍至少四帧、跨度至少 300 毫秒。截图无法排除采样之间的瞬时变化。

输出中 `leadIn.samples` 是预读总数，真正采用的数量在 `watch.earlierSamples`。成功收件时 `arrivalMs + afterArrivalMs` 等于本次 Python 的 `wallMs`。即使任务没有到达，放弃、取消的预读也消耗了本机资源。遇到 handoff 应交回上游，遇到 inspect 或尚有 I/O 时独立核查，不能自动重发。

## 连接自己的代理

沿用 [SwitchSession 的宿主约定](MUSCLE.md#python)。下面的任务来源独立于目标面板，返回形如 `{"text": "ECHO", "on": True}` 的字典。授权范围必须包含本地预读。任务意图变动时立即递增 revision，换页时递增 visit，账号或权限变动时更换 authority。

```python
from reflexloop_switch import SwitchSession

async def serve(host, jobs):
    async with SwitchSession(
        authority=host.authority, visit=host.visit, capture=host.capture,
        pixel_labels=True, mac_ocr="auto", read_state=host.read_state,
        permit=host.permit, act=host.act, exclusive_reversible=True,
    ) as session:
        async for job in jobs:
            result = await session.run_planned(
                job.decide, revision=job.revision, allow_local=True,
                overlap=True, early_layout=True,
            )
            yield result
            if result["status"] not in ("changed", "already") or result["closed"]:
                break
```

- `mac_ocr="auto"` 使用简体中文、繁体中文和英文。`"en-US"` 只识别英文。两种选项均要求 `pixel_labels=True`，与自定义 `recognize` 互斥。无法识字时不会自动切换到外部服务。
- `early_layout` 默认关闭。仅在可本地执行、首次遇到符合条件的新布局时尝试预读。预读没有输入权限。相似但有变化的画面仍走完整判断。返回旧页仍需至少四帧、跨越至少 300 毫秒。
- 只适用于独占、可逆、同向的小方框开关。宿主仍负责提供截图、教师、候选核对和最终输入。动作提交前必须同步核对、调用一次 commit 并立即执行。已派发后结果不明时，独立核对当前状态，禁止自动重试。

## 隔离宿主怎样缩短返回等待

在上面的第二条命令后加 `--locked-returns`。回放器独占图像，没有网络、计时器或其他输入。第 8 和 9 步应显示 `locked-return`，第 10 步仍应停止。只有 Watch 判断页面身份的采样减少，权限、输入前核对与结果验收仍需各自的现场证据。

**仅当宿主已独占渲染完成的面板，且能冻结无关输入、导航、动画、定时器和异步更新时使用。** 普通桌面截图和一般网页请保留默认等待。PanelReservation 只是宿主提供的凭证，创建它没有锁定应用的能力。

在上面的 SwitchSession 构造器里可选传入 `return_lease=host.current_reservation`。这个同步方法只返回当前凭证，无锁时返回 None。下面是独占宿主内部的操作顺序。冻结应允许指定的可撤销动作和它的正常反馈。

```python
from reflexloop_switch import PanelReservation

# The host provides and enforces both the lock and its revocation hook.
async with host.freeze_rendered_panel() as lock:
    hold = PanelReservation(host.visit())
    try:
        lock.before_loss(hold.revoke)
        host.reservation = hold
        result = await session.set("ECHO", True, allow_local=True)
    finally:
        hold.revoke()
        host.reservation = None
```

仅用于切页后首次允许本地操作的请求。每次新访问创建新凭证，同一请求持续返回同一个对象。锁若提前失效，必须在放行外部变化之前同步调用 `revoke()`。更换或撤销凭证会中断请求。若已尝试输入，检查实际状态，不能自动重发。仅当返回另一面板且与最近验收的完整终态一致，两张现场图和版本又一致时才允许缩短观察。[完整条件](../rows/LOCKED-RETURNS.md)

## English

Run the two commands above from the repository root on macOS with Python 3.10+, Node 20+ and Xcode Command Line Tools. Append `--trace` for JSON lines. The offline walkthrough replays recorded synthetic frames with real Apple Vision, scripted state readings and simulated inputs. It stops on an unexpected outcome. It never captures your desktop or calls an online teacher.

The first three requests calibrate and verify an indicator. Steps 4 and 6 encounter new layouts. With `--early`, local OCR may overlap the stability window. Step 5 needs no click. At steps 8 and 9 the goal changes on a previously verified layout. Both returns still need at least four fresh samples spanning at least 300 ms. Step 10 is an altered near copy. The controller declines without dispatch.

Use the Python example only on an exclusively owned, reversible surface with independent square indicators of uniform polarity. Advance the job revision when intent changes, the visit on navigation and the authority generation on account or permission changes. Keep the planner independent of the destination. The host verifies the inventory and must check identity, commit once and send input synchronously. Stop and independently inspect any uncertain effect.

Choose `mac_ocr="auto"` for Simplified Chinese, Traditional Chinese and English, or `"en-US"` for English only. Omit the custom recognizer. Early layout is opt-in and requires local reuse, overlapping planning and authorization for local reads. It cannot grant an action. The host supplies the state teacher separately.

OCR counts completed recognition requests including extra crops. Reads count scripted state checks. Clicks are simulated. The overlap is already included in the Python wall time, which includes first Vision startup, transport and verification but excludes opening the session, switching panels and scoring. This replay does not estimate online model speedups.

### Waiting for an instruction on a new visit

The four commands above compare waiting until delivery, overlapping a known task with `--planned`, observing before a version exists with `--observe`, and immediate delivery. The explicit 350 ms delay is simulated on navigation only. Never add a delay in production. Use `set` for a known target and `run_planned` when a task version already exists. The new API covers a different ordering of events and need not outperform either.

Use the queue example above once per newly authorized visit. The independent, cancellable receiver returns None or a complete message stamped by its producer with a monotonically increasing integer revision. Do not relabel stale messages. The synchronous revision callback must reflect current intent at delivery and through verification. Handle queue acknowledgement separately. Reading the panel requires prior permission. This mode does not use a frozen return lease. Keep final input exclusive.

Before delivery the controller may take 1–24 samples (default 12). With Apple Vision, opt into local pre-reading via `early_layout=True`. The controller still needs a fresh matching frame and version after delivery. A gap over 250 ms invalidates earlier samples. At least four observations spanning 300 ms are required. The total deadline includes the queue wait. The shorter dispatch budget starts at delivery, including unfinished pre-reading. Stop on handoff and inspect uncertain effects independently.

Read `shots` as all fixture capture calls, `prior` and `live` as Watch samples credited from each phase. A pending pre-read may finish after delivery. Compare both `post_ms` from delivery and `total_ms` from panel readiness. A dash means the controller stopped before delivery. Do not sum the two. JSON includes `leadIn.samples` for all pre-read frames and `watch.earlierSamples` for the subset credited. Discarded work still consumes resources.

### Frozen returns in Python

Append `--locked-returns` to the second command. The replay owns the only writer to a fixed set of PNGs. Only steps 8 and 9 should use two live Watch observations. Step 10 must still stop. Authorization, final input checks and effect verification require additional reads.

Leave this off for ordinary desktops and websites. Only an owner with a fully rendered, exclusively frozen surface may supply the synchronous `return_lease=host.current_reservation` callback. Return None without a lock. The host must block unrelated input, navigation, timers, animation and external updates through verification. A PanelReservation cannot create that freeze. Follow the host-side sketch above. Supply a fresh object on navigation and return that identical object throughout the request. Synchronously call revoke before losing exclusivity. The reservation may be consumed even on a first visit to an unfamiliar panel.

Only an exact match to the latest verified postcondition on a different panel can qualify. Two fresh samples must agree within 250 ms. Losing the reservation stops the transaction. Check uncertain effects independently before doing anything else. See [the full owner contract](../rows/LOCKED-RETURNS.md).

License · MITNC-1.0
