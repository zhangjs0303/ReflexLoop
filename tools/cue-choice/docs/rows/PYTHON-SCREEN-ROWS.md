# 从表格截图选择另一屏的开关 / Read a table and operate a second view

[English](#english) · [重启后复用 / Restart](CHOICE-RESTART.md) · [同屏核对 / Matched traces](MATCHED-ROWS.md) · [双屏视觉教师 / Screen teacher](SCREEN-HARNESS.md) · [Python 独占面板 / PanelOwner](PANEL-OWNER.md) · [可选数字组合 / Numeric parts](SHEET-PARTS.md) · [Python 示例](../../row_practice.py) · [已有结构化数据时](PYTHON-ROWS.md) · [截图要求](SCREEN-ROWS.md)

一张画布列出服务名和日期。另一页有相应的预览开关，行序或布局可以不同。Python 宿主提供指令和截图，代理从画面读取行值，选出完整名称，再在开关面板重新定位。

## 运行

按 [Python 环境说明](PYTHON-ROWS.md) 安装 Playwright 和 Chromium。下面的示例需要 macOS、Swift 命令行工具和 Apple Vision。在仓库根目录运行。

```sh
python3 tools/cue-choice/row_practice.py --screen
python3 tools/cue-choice/row_practice.py --screen --fresh-cells
python3 tools/cue-choice/row_practice.py --pixels
python3 tools/cue-choice/row_practice.py --screen --canvas-checks
```

第一条允许复用已核对的单元格文字。第二条每次都识别整张表。第三条使用上游提供的结构化行数据。第四条在浏览器内逐像素复查来源画布。四个入口共用相同的十项请求和开关读图程序。加 `--trace` 可输出测试用的逐行 JSON。实际业务表格和截图请保留在私有环境。

两张页面均为隔离的无头 Chromium。日期显示在 Canvas，读表接口只得到 PNG 和列名。选择教师是排序脚本，开关状态教师读取页面控件。宿主独立检查可操作区域，并在执行后比对所有读出的行、目标、可信鼠标事件和其他开关状态。没有系统鼠标或在线模型调用。

### 重点看第 8 和第 9 步

- 第 8 步交换了日期的位置，画面中的单元格字形都见过，`srcOCR` 可以是 no。指令却从最早变成了最晚，`choice` 应为 agent。
- 第 9 步出现新日期，需要重新识字。指令回到最早，之前核对过的规则可以选择 Mint，`choice` 和 `switch` 都是 local。

| 输出 | 含义 |
| --- | --- |
| hits | 同一列中完全匹配的单元格个数及总数，包含表头。默认只要有一个未知单元格，仍须扫描整张表。 |
| srcOCR / dstOCR | 来源表是否请求 OCR，以及开关标签的 OCR 完成次数。 |
| checks | 调用来源读图接口的次数，含 Python 提交前的额外检查。对应 sourceCaptures。 |
| PNG / live | 来源页面截图导出次数与浏览器内成功复查次数。对应 sourceExports 和 canvasRechecks。 |
| result.sourceTransfers | Python 向 Node 发送完整来源 PNG 的次数。相同请求内每次重新读图，字节与首图相同才只发确认。 |
| choice / switch | 选择目标名称和判断开关状态分别走哪条路径。 |
| result.wallMs | 一次 Python 请求内的全部耗时。包括通信和状态检查。排队接口还计入等待发布，常规接口在发布后调用。比较两条路径请看 total。 |

## 接入

将 [SwitchSession](../switches/PYTHON-SWITCH.md) 的 row_source 设为下列对象。保持同一授权来源、任务域和账号。跨域时关闭旧会话。下面假定 owner 和 agent 由现有应用提供。

```python
from reflexloop_switch import ScreenSource, SwitchSession

source = ScreenSource(
    snapshot=owner.intent, capture=owner.capture_table_png,
    columns=["Service", "Date"], mac_ocr="en-US",
    choose=agent.choose_label, approve=owner.approve_preview,
    reuse_cells=True, parallel_views=True,
)
async with SwitchSession(
    row_source=source, authority=owner.authority, visit=owner.visit,
    capture=owner.capture_panel, read_state=agent.read_state,
    pixel_labels=True, mac_ocr="en-US",
    permit=owner.permit, act=owner.act, exclusive_reversible=True,
) as session:
    async for event in owner.ready_tasks():
        result = await session.run_rows(reuse_choice=True, allow_local=True)
        if result["closed"] or result["status"] not in ("changed", "already"):
            break
```

- `owner.intent()` 同步返回且只返回三个字段，例如 `{"instruction":"Enable the earliest preview","on":True,"revision":42}`。每次提交及任何内容、意图变化都要提升整数版本。传入预填的 rows 会被拒绝。
- `await owner.capture_table_png()` 返回完整来源图的 PNG 字节。`await owner.capture_panel()` 返回目标面板 PNG 与版本的二元组。两边均需独立授权。选择教师和批准回调收到从截图解出的表格，字段名与可见列名一致。
- 来源图要求平坦背景、清晰间隔、每格一行。第一列是与整个开关清单匹配的名称。其余列为布尔值、安全整数或 ISO 日期。表头、单元格数量、位置和类型必须一致，OCR 置信度至少 0.95。置信度不能排除误读。
- 可将来源的 `mac_ocr` 替换为自有的异步本地 `recognize(png)`，返回尺寸与文字框。默认串行。`parallel_views=True` 要求目标面板使用独立的本机 Apple Vision 读图器，且允许在目标名称确定前检查面板。两种 OCR 均无自动外发回退。
- `reuse_cells` 只在请求通过后保存单元格的图像摘要和文字，同列最多复用完全相同的字形。缓存总计最多 256 项，失败后清空。选行与开关复用另行启用。切换指令保留最多八个组合的选行记录。
- 实际输入前，宿主需独占两个界面并在最终位置和权限检查通过后同步调用 commit。截图不能排除两帧之间的瞬时变化。输入前遇到变化就停手，输入后不确定则独立核查，不自动重试。限可逆预览。

## 面板已经显示，任务还没到

例如你刚刚打开预览面板，上游仍在生成下一张表。可用 `run_rows_on_arrival` 利用这段间隔检查目标面板是否稳定。任务已经就绪时直接用 `run_rows`。不要人为推迟任务。

```python
# Inside an open SwitchSession with a ScreenSource and a new visit.
async def ready():
    publication = await owner.wait_for_sheet()
    if publication is None:
        return None
    return publication.revision

result = await session.run_rows_on_arrival(
    ready, reuse_choice=True, allow_local=True,
    max_frames=12, timeout_ms=30000, dispatch_within_ms=15000,
)
```

1. 新面板完成授权后由宿主增加 visit。该方法每次访问只能用一次。等待期间仅观察目标面板，最多 1–24 帧。启用 parallel_views 和 allow_local 后可提前用本地 OCR 读布局。此时不会读来源表、调用选择教师或申请点击。
2. 上游提交完整画面和指令后，ready 返回当前整数 revision。宿主的同步 snapshot 必须给出同一版本。无任务时返回 None。重复版本、变更或过期都不发出新点击。回调必须能被取消，不要在回调中执行输入。
3. 请求到达后重新取目标图。先前观察和当前图一致才有机会复用。采样断开超过 250 毫秒会舍弃旧观察，重新满足稳定窗口。来源图仍要完整复查。任务发布前的观察不能直接授权。
4. timeout_ms 包含全部等待。dispatch_within_ms 从 ready 返回起算，包括尚未完成的截图和 OCR。失败后检查 status、closed 和 pendingHost。对于 inspect，先独立确认效果，禁止自动重试。

复用已有 [JavaScript 示例](VISIT.md) 的模拟延迟。在首次进入 B 和 C 时分别延迟 350 毫秒发布指令。两边的表格均已绘好，发布前不允许读表。去掉两条命令中的 `--arrival-ms 350` 可检查立即到达的开销。加 `--trace` 获取明细。

```sh
python3 tools/cue-choice/row_practice.py --screen --arrival-ms 350
python3 tools/cue-choice/row_practice.py --screen --arrival-ms 350 --observe
```

输出 reply 是发布到完成的毫秒数，total 从模拟等待开始计到完成。两者均不含建页、切页、绘制和外部评分。JSON 的 delivery.waitMs、responseMs、totalMs 对应实际等待、响应和合计。result.watch.earlierSamples / liveSamples 只统计稳定性检查采用的提前帧和实时帧，权限核验和读回还需要另外取图。

## 可选的画布复查

例如第 6 步要打开 Mail。普通读图器每次检查都从浏览器导出一张截图。使用 [CanvasSource](../../canvas_source.py) 时，首次仍截整页图，并将它解码后与画布的全部像素核对。接下来每次都读取当前画布，逐点对照首图，完全一致才返回原图。下一条请求重新截整页。不会读取绘图指令、文本或业务记录。

```python
from canvas_source import CanvasSource

async with CanvasSource(sheet_page, revision=lambda: owner.intent()["revision"]) as reader:
    source = ScreenSource(
        snapshot=owner.intent, capture=reader.capture, columns=["Service", "Date"],
        choose=agent.choose_label, approve=owner.approve_preview, mac_ocr="en-US",
        reuse_cells=True, parallel_views=True,
    )
    # Open, use and close the SwitchSession here, inside the reader lifetime.
```

仅用于可信宿主独占、样式静态、离线的 Chromium 来源页。body 仅含一个铺满视口、比例 1:1、不透明的 sRGB 2D Canvas。限每边 4096 像素以内，总计不超过 400 万像素。只允许请求之间重绘，禁止其他脚本、导航、动画和并发写入。接入第三方页面、普通窗口、游戏或浮层时保留默认截图路径。

每次都检查元素身份、几何、样式和 DOM 变动。画布复查只能观察画布自身，浏览器外部遮挡和两次采样间发生又恢复的重绘仍可能漏掉。宿主须在每次变化时增加版本号并独占到输入结束。任一检查异常就关闭读图器。本次输入前交还控制，已尝试输入则进入 inspect，独立核实后再决定下一步。

## English

Run the four commands above from the repository root using Python Playwright, Chromium, Node 20+ and Apple Vision on macOS. The first reads a Canvas table with exact cell reuse. The second scans the full table each time. The third receives typed rows. The fourth enables exact in-renderer rechecks on a dedicated source page. All use the same destination label reader. Append `--trace` for fixture JSON. The teacher sorts parsed values and the state reader uses native checkbox state. The scorer compares every decoded row, trusted browser input and final effect independently. No online model or desktop pointer is involved.

At step 8 the cells move but all glyphs are familiar. OCR can be skipped while the reversed instruction needs a teacher. At step 9 a new date requires OCR but the earlier rule can select Mint locally. Read hits as matching cells including headers, srcOCR as a full source scan, dstOCR as completed destination scans and checks as source observations including Python's final check. PNG counts screenshot exports and live counts successful renderer rechecks. The trace reports these as sourceCaptures, sourceExports and canvasRechecks. sourceTransfers counts full source images sent from Python to Node. Identical bytes within one request need only a confirmation after a fresh read. A cell hit alone does not save a full scan. Compare total request wallMs separately from page setup, navigation, painting and scoring.

Use the Python example with an exclusive, reversible host. The synchronous snapshot returns only instruction, on and revision. Increment revision on every submission and every change. Awaitable capture returns a PNG for the table, while destination capture returns PNG bytes and a version. The planner and independent approval callbacks receive the decoded table with the visible column names. Supply a flat, well-separated grid with one line per cell and exact headers. The first column must match all destination labels. Other columns accept Booleans, safe integers or ISO dates. A confidence threshold cannot guarantee correct OCR.

A local async recognize callback may replace the source Mac reader. Concurrent views are opt-in and require separate authorization and a built-in Mac reader on the destination. Accepted cells can contribute up to 256 exact same-column glyph records per session. Failures clear cell reuse. Up to eight task identities retain separate choice histories. Keep source and destination stable through the synchronous final commit. Stop on drift, inspect uncertain effects separately and never auto-retry.

### Observe a new destination while waiting for a sheet

Use the Python ready callback above only on a newly authorized visit with ScreenSource. Increment visit first. Publish the complete source and intent before returning the current integer revision. It must match the live snapshot and exceed the last consumed revision. Return None to decline. The callback must support cancellation and must never dispatch input. Use run_rows for an available request or a continuing visit.

Up to max_frames destination samples can be collected before publication. With parallel_views and allow_local enabled, local layout recognition may run as well. No source access, teacher selection or input grant occurs during this wait. A fresh destination sample must match after publication. Gaps over 250 ms invalidate earlier samples. The host still protects both views through commit. timeout_ms includes waiting. dispatch_within_ms starts when ready returns and includes outstanding work. Stop on handoff or a closed session. Inspect uncertain effects independently before proceeding.

Run the two arrival commands above with the same simulated delay for the first B and C visits. Remove the delay from both commands to check immediate publication. Compare total from the start of the simulated wait and reply from actual publication, in milliseconds. Both exclude setup, navigation, painting and external scoring. In the trace use delivery.waitMs, responseMs and totalMs. Request wallMs includes the wait only for the queued interface. watch.earlierSamples and liveSamples count stability samples only. Never add delay to a real workflow.

### Optional Canvas rechecks

Use the CanvasSource example above only on a trusted, exclusive, offline Chromium page. The body must contain just one opaque full-viewport sRGB 2D canvas with static styling at 1:1 scale, up to 4096 pixels per side and four million pixels in total. Keep the session inside the reader lifetime. Permit repainting between requests only. Exclude other scripts, navigation, animations and concurrent writers. Keep normal screenshots on third-party pages, games and composited windows.

Each new revision starts with a full screenshot checked against the entire live bitmap. Each subsequent check reads all pixels again and compares them locally to that decoded screenshot. Identity, layout, styles and DOM mutations are checked as well. These checks cannot see external overlays or transient repaints between samples. The host must guard all changes and increment the revision. A failed check retires the reader. Hand back before input or inspect a possibly completed input independently.

License · MITNC-1.0
