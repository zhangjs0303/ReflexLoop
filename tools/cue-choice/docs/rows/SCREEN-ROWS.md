# 从一张表的截图操作另一屏 / From a screenshot to another panel

[English](#english) · [可选数字组合 / Numeric parts](SHEET-PARTS.md) · [选择器 / Selector](ROWS.md) · [接入开关 / Switch pilot](../switches/MUSCLE.md)

[Python 双屏十步操作 / Python integration](PYTHON-SCREEN-ROWS.md)

## 先看八次离线操作

在仓库根目录完成 [Playwright 与 Chromium 安装](../switches/MUSCLE.md#先自己试)。macOS 上还需要 Swift 和 Apple Vision。两张页面都在后台的隔离浏览器里，系统鼠标保持原位。

```sh
node tools/cue-choice/row-practice.cjs --screen
```

一张 Canvas 画出名称和日期，另一张页面显示可撤销的预览开关。选择器拿到指令和来源 PNG 识别出的行。目标开关的标签另做一次截图定位。脚本教师在需要时选择名称，原生控件读数模拟开关教师。宿主核对授权，操作结束后才对照原始数据检查每个单元格、选中的目标、浏览器点击及全部开关状态。

- **第 3 次**。同样的文字换行。系统重新从当前图找单元格，恰好每个单元格都能用已有文字解释。选择器仍要问代理，因为“选第一行”和“选最早日期”第一次给出不同答案。
- **第 6、7 次**。新名称和新日期都没见过。来源表仅两个表头可复用。需要重新识字，选哪一行和判断开关状态都可以在本地完成。
- **第 8 次**。日期调换位置，指令反转为选最晚日期。文字即使能复用，目标仍要重新决策。

`source OCR` 表示这次整表识字，`source cache` 表示每个文字块都命中。分数的分子是已知块数量，分母含表头。标记只描述来源表，目标面板独立定位。默认只要有一个陌生块就重读整表，并与已知块交叉检查。已知块的像素摘要绑定列、表头或正文身份、尺寸、底色与完整文字区域，允许换行。只有接受的请求才会把新块记在内存中。每个读取器最多保留 256 项，关闭清空。复用识字结果不能纠正第一次误读。

<a id="parallel"></a>

## 等画面稳定时，能先识字吗？

```sh
node tools/cue-choice/row-practice.cjs --parallel
node tools/cue-choice/row-practice.cjs --parallel --trace
```

`--screen` 按顺序读两屏，`--parallel` 让来源表识别和目标面板观察同时开始。两条命令都能在末尾加 `--trace` 输出八次合成请求的 JSON。它包含示例输入、验收结果、调用次数和时间，便于逐步复查。

接入时在下面的 `createScreenRows` 参数中加入 `parallelViews: true`，默认关闭。它允许在决定目标前读取两屏。只应在已授权、可独立读取的两块区域上启用。目标 pilot 需配置本地截图识字器，来源和目标需能同时工作，不能共用同一个单请求 OCR 进程。

在学会开关后，宿主报告进入新面板，Watch 发现陌生截图，就可以先让本机 OCR 找候选名称。此时没有确认页面身份，也没有增加训练证据。Watch 仍要拿到至少四次一致的观察，跨度至少 300 毫秒。只要一帧改变，临时结果就作废。超时、目标变更和撤权仍会阻止输入。来源核对、完整名称集合检查、权限与结果检查都保留。两屏不共享权限。

**指令立即到达时**，系统拿到第一张目标截图就开始计时。解码和寻找候选所用的时间也在这段观察期里。下一次截图根据已有采样的实际跨度安排。举例说，如果前三张相同的图已经跨了 240 毫秒，最后一次只需再等约 60 毫秒就可以请求截图。真正计入稳定检查的仍是四次实际观测。相邻采样间隔超过 250 毫秒会重新计数。

**点击后**，若本地执行了点击且启用了双屏并行，系统会先请求来源表的新截图，在等它返回时解码目标图并检查是否只有目标开关变化。两项都通过才再次截取目标屏，随后才能确认成功。任一环节失效或中途取消时，已经发出的点击须由宿主检查，禁止自动重发。无需点击、教师操作或顺序读取时沿用原来的核验顺序。

读日志时先看整个请求的 `wallMs`，再看以下时间。它们可能重叠，不能直接相加。

| 字段 | 毫秒含义 |
|---|---|
| `sheet.sourceStartMs` 到 `sheet.initialMs` | 来源首次截取、解析、复查的开始与结束，均相对本次调用 |
| `sheet.sourceCaptureMs` | 来源所有截图耗时之和，含派发前与回读时的复查 |
| `watch.samples` 与 `watch.spanMs` | 新面板连续采样数与首末采样时间差，后一项以毫秒计 |
| `timing.watchMs` 与 `timing.waitMs` | 从拿到目标图到稳定检查结束的时长，以及其中等待下一帧的时间 |
| `timing.pairedReview` 与 `timing.effectWhilePendingMs` | 是否并行回读，及发起来源复查后同步核对目标效果的时长，不能视为实际节省 |
| `timing.speculativeMs` 与 `timing.layoutOverlapMs` | 提前定位总时长和其中与稳定检查重合的时长 |
| `timing.layoutMs` 与 `timing.captureMs` | 稳定后读取布局的耗时，以及整次 pilot 调用中显式请求截图的累计耗时 |
| `sourceOCR` 与 `destinationOCR` | 示例内分别累计的两端 OCR 调用，首次启动也计入 |

`timing` 下的起点以及 `dispatch.committedMs` 以目标 pilot 为原点。图上对齐到整次调用时可加上 `sheet.pilotOffsetMs`，其中存在微小的函数调用开销。没有点击时派发时间为空。重叠时长表示两个工作区间在时间上重合，实际省时需要另看整次耗时。

[如果面板先出现，可以从实际观察中保留稳定时间 / Observe a new visit before a goal arrives](VISIT.md)

## 只读试一张自己的图

截取单独一张无边框、纯色背景、有完整表头和行列留白的表。下面的列名必须替换成图片里逐字对应的列名。首列为名称，其余列取日期、安全整数或小写 true、false。命令只读本机文件，不接控制器。

```sh
node tools/cue-choice/inspect-sheet.cjs --english table.png Service Date
node tools/cue-choice/inspect-sheet.cjs --english --show table.png Service Date
```

默认只显示行数、数据列名与类型。`--show` 会把名称和内容打印到终端。中英文混排可省去 `--english`。不同语言设置可能改变识别置信度。每一项都要达到 0.95，并与图上的文字位置对应。阈值无法保证读数正确。不要反复尝试语言设置直到某次放行后自动点击。

## 接入已有代理

```js
const {createScreenRows} = require('./tools/cue-choice/screen-rows.cjs');
const {createMacOCRWorker} = require('./tools/cue-choice/macos/ocr-worker.cjs');

// pilot is a dedicated Watch or Playwright switch pilot.
// owner and agent belong to the application. Use a separate OCR worker
// for the source if the destination also needs screenshot localization.
const ocr = createMacOCRWorker({language: 'en-US'});
const rows = createScreenRows({
  pilot,
  columns: ['Service', 'Date'],
  revision: () => owner.revision(),
  capture: ({signal}) => owner.readOnlyTablePNG(signal),
  recognize: ocr,
  decide: (task, {signal}) => agent.chooseExactLabel(task, {signal}),
  approve: (task, goal, {signal}) => owner.allowPreview(task, goal, {signal}),
  reuseCells: true
});

async function preview(instruction) {
  return rows.run({instruction, on: true, reuseChoice: true, allowLocal: true,
    dispatchWithinMs: 15000, timeoutMs: 30000});
}

async function close() {
  rows.close();
  try { await pilot.close(); } finally { await ocr.close(); }
}
```

截图回调返回 PNG Buffer，最多 8 MiB、约 419 万像素。2–16 个数据行，1–8 个值字段。严格的 YYYY-MM-DD 日期，每列类型统一。行与行至少隔 6 个空白像素，最矮一行的文字像素高度至少 12。不同列的整列文字之间需有至少最矮行高度 1.3 倍的空白。OCR 返回整图 width、height、lines。每个单元格只允许一个读数，含 text、confidence 和整图像素坐标 x、y、width、height。可接其他本地识字器。图形、网格线、底纹、折行和缺格会影响分割。不要用于有遮挡、滚动、部分加载或重要信息在截图外的页面。

`reuseCells`、`reuseChoice`、`allowLocal` 默认各自关闭。依次控制是否记忆文字、是否让已学规则选目标、是否让已学图案判断开关。调用方仍须提供同步递增的任务版本、原始指令、列名、观察和输入授权。目标完整名称集合要与来源一致。切换账号、用途或权限范围时重建两个实例。先看[规则允许学什么](ROWS.md)，尤其是当前候选集不能表达的业务条件。

| 来源表发生变化的时点 | 控制器反应 |
|---|---|
| 识字期间 | 读取后复查原始 PNG，发生变化就不规划 |
| 规划、授权期间 | 派发前复查，变化则交回代理，不点击 |
| 已经达到目标状态 | 复查后才接受，无需点击 |
| 点击之后 | 复查失败返回 inspect，停止复用，不重试 |

来源检查使用 PNG 字节精确相等。重新编码可能导致保守退出。两张截图和一次点击无法构成原子事务。宿主必须保证独占输入，在任务或权限改变时同步递增版本，并保证最后授权到派发间两屏不变。出现 `handoff` 返回上游。`inspect` 或 `pendingHost` 需要独立核实，禁止自动重试。只接入授权、可撤销、同一含义的开关预览。

## English

Run the first command on macOS to exercise a read-only Canvas table and a separate switch panel in headless Chromium. The planner receives rows extracted from pixels. The host supplies the current instruction, exact column headers, version, access and input permissions. The demo uses a scripted planner and a native switch-state reader. The scorer compares the observed table and final effects with the fixture after execution. No online model or desktop input is used.

The second pair of commands checks a local PNG without connecting an input host. Replace the headers, drop `--english` for mixed-language OCR, and use `--show` only when it is appropriate to print all cell contents. Use an isolated, opaque, uniform background with one word or line per cell. The first column names every target. Include 2–16 full rows and 1–8 Boolean, integer or ISO date columns. Each column needs a consistent type. All OCR boxes must line up with ink, meet 0.95 confidence and match the complete grid. Neither a score nor an exact cache hit proves correctness.

In the JavaScript example, supply a trusted read-only capture function returning PNG bytes. A local recognizer receives a cleaned PNG and a cancellation signal. Return image width, height and one line per cell with text, confidence and pixel x, y, width and height. Reusing exact cell text, selecting a target locally and reading switch state locally are independent opt-ins. One unknown cell requires a fresh scan. Only accepted operations populate the optional in-memory cache. Source and target names must match in full.

The source is checked after reading, before dispatch and again before accepting an effect. A byte change before input yields a handoff. After dispatch, inspect independently and do not retry. The host must reserve both surfaces through dispatch and advance the synchronous revision on every change. Screenshots cannot close a race between the final check and a click. Use only dedicated reversible previews. Close the controller, pilot and worker separately.

`wallMs` starts at the call to the screen adapter and includes initial capture and parsing, planning, state observation and final checks. It excludes page setup, switching, drawing and external scoring. In sequential mode the initial source read consumes the input budget before the remainder is passed to the destination pilot. `sheet.initialMs` measures the first read and its confirmation. Destination timing starts later. Practice timings do not establish an end-to-end speedup over a live model.

### Reading both views concurrently

Use `--parallel` instead of `--screen` for the same offline requests with overlapping reads. Append `--trace` to either command for JSON. Set `parallelViews: true` on `createScreenRows` only for two independently authorized views and separate local screenshot readers that may run simultaneously. This opt-in permits reading the destination before the goal is known. The source and destination now share a dispatch window. The caller must still guarantee the final input boundary.

On a new visit with an active visual skill, the first unfamiliar frame may start label discovery while Watch observes at least four matching frames over at least 300 ms. Only a confirmed surface and the original frame can use the provisional layout. A change or withdrawn grant vetoes the input. No control becomes authorized through early recognition. A pending reader can require inspection even if nothing was clicked.

For immediate requests, Watch starts the clock upon receipt of the first destination capture. The next poll takes account of decoding time and elapsed observation time. `watch.spanMs` reports the actual span on a new view. A gap over 250 ms breaks continuity. A receipt for the same unchanged visit can still use a single live frame.

After a local click with parallel views enabled, the controller requests a fresh source image while checking the destination effect. Only after both succeed does it capture the destination again. A pending read retains the host lock. Inspect any uncertain dispatch independently. `timing.pairedReview` tracks use of this path. `timing.effectWhilePendingMs` measures synchronous verification work after launching the read, without implying an equivalent saving. Teacher actions, no-ops and sequential readers keep their original ordering.

Use `wallMs` for the whole request. The source interval runs from `sheet.sourceStartMs` through `sheet.initialMs`. Add `sheet.pilotOffsetMs` to pilot-relative start times for approximate alignment. Watch includes its waits and captures. `timing.layoutOverlapMs` is the intersection of the early layout and Watch intervals. Overlap is not a measured speedup. The start of the pilot and the initial source read may now overlap. Do not add their durations.

License · MITNC-1.0
