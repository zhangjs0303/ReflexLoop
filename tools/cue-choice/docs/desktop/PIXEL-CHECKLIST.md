# 看截图操作 Mac 草稿 / From Chromium practice to AppKit pixels

[English](#english) · [接入教师 / DeepSeek Harness](PIXEL-HARNESS.md) · [示例](../../pixel_checklist_agent.py) · [截图接口](../../reflexloop_pixels.py) · [宿主](../../macos/ChecklistPreview.swift) · [回归测试](../../test/test_pixel_checklist.py)

先在 Chromium 练习四张合成报价单，关闭浏览器。两张新的 Mac 草稿换了菜单、数据和行序，第二张还调换了资格列和评分列。系统带过去的经验包括选行规则和中间三个栏目的顺序。桌面端不再学习。要看区别，可以对照[直接读取原生控件的版本](NATIVE-CHECKLIST.md)。

## 复现 / Run

在仓库根目录运行。需要 macOS、Swift 编译器、Node 和 Python 3.10+。建议使用虚拟环境。每次保存截图都需要一个新目录。

```sh
python3 -m pip install playwright==1.60.0 Pillow==12.1.0
python3 -m playwright install chromium
python3 tools/cue-choice/pixel_checklist_agent.py --trace --capture pixel-views > pixel-trace.json
python3 tools/cue-choice/pixel_checklist_agent.py --fault tie
python3 tools/cue-choice/pixel_checklist_agent.py --fault interrupt
python3 -m unittest discover -s tools/cue-choice/test -p 'test_*checklist.py' -v
```

## 先看第六步

打开两张单名含 `-06-` 的画面。第一张路线表的合格最高分是 80，落点在第三行。第二张里 109 不合格，合格最高分 94 移到了第一行。查 JSON 的 `desktop[1].taps[5]` 可看到实际发送的 PNG 像素坐标，原点在左上角。下一帧顶部回执显示 Route 6.4。

| 第二张单 | 已执行点击 | 结果 |
| --- | ---: | --- |
| 换列 | 14 | 完成七项，三次开栏目和七次选行由本地规则决定 |
| 合格最高分同为 88 | 7 | 打开承运商，停在选行前，ambiguous-choice |
| 点击之前插入复核提示 | 6 | 版本从 7 变成 8，尚未发出第七击，view-changed |

两张正常单共 60 次取图。30 次首读调用 Apple Vision，其中一张缺字又补读一次。另 30 次重复核对命中了同版本、同 PNG 的缓存。两单的 30 份观察记录在封存后都与原生控件状态逐项一致。表格打开时，剩余栏目继承上次菜单。中断时检测到版本改变就停，没有靠 OCR 读懂提示。次数来自一轮离线回归，字体与系统版本可能影响补读。

## 接入已有代理

沿用 [Checklist 的逐单授权与逐次许可](NATIVE-CHECKLIST.md)。把以下适配器作为 skill.run 的第一个参数，每张单重新创建。record、overview 由宿主确认。入口函数见 [operate](../../pixel_checklist_agent.py)。

```python
from reflexloop_pixels import PixelChecklist

surface = PixelChecklist(record=record, overview="Preview",
                         capture=capture, tap=tap,
                         recognize=primary_ocr, retry=secondary_ocr)
result = await skill.run(surface, record=record, authorize=authorize,
                         choose_section=choose_section, permit=permit,
                         verify=verify, within_ms=60000)
```

- `capture()` 异步返回版本号和完整不透明 PNG。输入独占，所有变化都要递增版本，成功动作恰好增加一。许可之后重新截图。版本或文件内容有变化就停止。
- `tap(revision, x, y, deadline_ns)` 在同一临界区核对当前权限、版本、单调时钟和真实命中区域，成功才返回 True。宿主收到坐标，不接收目标名称。不得重放过期动作。
- 主识别器和可选补读器异步接收 PNG，返回 width、height 和 lines。每个文字框有 text、x、y、width、height、confidence。补读仅用于缺单元格或有未解释的深色笔画。已有可读文字和位置必须相容。两次 OCR 共用 Apple Vision，无法提供相互独立的语义担保。
- 仅支持浅色背景、深色文字、浅灰按钮、栏标题、对齐表格和两行回执。适配器据此估计画面可操作。OCR 自信地读错分数、细小遮挡和界面语义变动都可能漏检。业务验收和撤销仍归宿主。
- 离屏宿主用真实 NSButton 命中测试与 performClick。只在合成草稿中运行，不接触全局鼠标或屏幕。像素模式关闭了 read 和按名称 press。finish 永久关闭操作后才返回控件记录。主程序构造了草稿，脚本教师知道分支顺序。接口隔离不能防范任意同进程代码。

## English

Use the commands under **Run** on macOS with Swift, Node and Python 3.10+. Use a fresh directory for each capture. The source practices on four synthetic Chromium drafts and closes the browser. The Python session transfers the learned row policies and middle three section choices to a private AppKit view. There is no target practice. A scripted teacher supplies the four variable section choices on each completed draft. No live model or end-to-end speed comparison is involved.

Compare the two images containing `-06-`. The best eligible route moves from row three (80) to row one (94). The ineligible score of 109 is skipped. The next screenshot shows the receipt. Each draft took 14 coordinate taps, including ten local decisions. The normal run produced 30 distinct states, 30 repeat captures served from an exact revision and PNG cache, and one extra OCR pass. All 30 recorded views matched the native transcript after sealing. The tie stopped after seven taps. The interrupt stopped after six on a changed revision before interpreting the warning.

Create a fresh PixelChecklist per record as above. The adapter consumes a trusted task context and async callbacks. Capture returns a monotonic revision and opaque PNG bytes. Tap accepts that revision, top-left pixel coordinates and an absolute monotonic deadline in nanoseconds. The host must exclusively own a reversible surface and atomically enforce identity, authority, revision, hit testing and deadline. Increment the revision on every change and exactly once per successful tap. Never queue retries. The private host uses native button activation without moving the system pointer. It blocks named actions and state queries in pixel mode. Only the terminal finish operation releases the native transcript and closes all further input. This isolates interfaces within a cooperative test harness.

OCR returns image width, height and lines with text, x, y, width, height and confidence. A second pass can supply omissions while retaining legible tokens and their positions. Both passes use Apple Vision. The parser assumes dark text on a light background, grey buttons, a heading, aligned rows and two receipt lines. It carries forward the menu while a table is open. Confident misreads, subtle overlays and changed business meaning can escape these checks. Keep application-level verification and cancellation in the host. See [the structured interface](NATIVE-CHECKLIST.md#english) for the policy callbacks.
