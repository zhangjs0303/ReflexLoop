# 从表格截图选择另一屏的开关 / Read a table and operate a second view

[English](#english) · [Python 示例](row_practice.py) · [已有结构化数据时](PYTHON-ROWS.md) · [截图要求](SCREEN-ROWS.md)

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
| hits | 同一列中完全匹配的单元格个数及总数，包含表头。只要有一个未知单元格，仍须扫描整张表。 |
| srcOCR / dstOCR | 来源表是否请求 OCR，以及开关标签的 OCR 完成次数。 |
| checks | 调用来源读图接口的次数，含 Python 提交前的额外检查。对应 sourceCaptures。 |
| PNG / live | 来源页面截图导出次数与浏览器内成功复查次数。对应 sourceExports 和 canvasRechecks。 |
| result.sourceTransfers | Python 向 Node 发送完整来源 PNG 的次数。相同请求内每次重新读图，字节与首图相同才只发确认。 |
| choice / switch | 选择目标名称和判断开关状态分别走哪条路径。 |
| result.wallMs | 一次 Python 请求内的全部耗时。含两个进程间的通信和状态检查，不含切页、绘制和评分。 |

## 接入

将 [SwitchSession](PYTHON-SWITCH.md) 的 row_source 设为下列对象。保持同一授权来源、任务域和账号。跨域时关闭旧会话。下面假定 owner 和 agent 由现有应用提供。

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

## 可选的画布复查

例如第 6 步要打开 Mail。普通读图器每次检查都从浏览器导出一张截图。使用 [CanvasSource](canvas_source.py) 时，首次仍截整页图，并将它解码后与画布的全部像素核对。接下来每次都读取当前画布，逐点对照首图，完全一致才返回原图。下一条请求重新截整页。不会读取绘图指令、文本或业务记录。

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

### Optional Canvas rechecks

Use the CanvasSource example above only on a trusted, exclusive, offline Chromium page. The body must contain just one opaque full-viewport sRGB 2D canvas with static styling at 1:1 scale, up to 4096 pixels per side and four million pixels in total. Keep the session inside the reader lifetime. Permit repainting between requests only. Exclude other scripts, navigation, animations and concurrent writers. Keep normal screenshots on third-party pages, games and composited windows.

Each new revision starts with a full screenshot checked against the entire live bitmap. Each subsequent check reads all pixels again and compares them locally to that decoded screenshot. Identity, layout, styles and DOM mutations are checked as well. These checks cannot see external overlays or transient repaints between samples. The host must guard all changes and increment the revision. A failed check retires the reader. Hand back before input or inspect a possibly completed input independently.

License · MITNC-1.0
