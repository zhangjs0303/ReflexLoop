# 从一张表的截图操作另一屏 / From a screenshot to another panel

[English](#english) · [选择器 / Selector](ROWS.md) · [接入开关 / Switch pilot](MUSCLE.md)

## 先看八次离线操作

在仓库根目录完成 [Playwright 与 Chromium 安装](MUSCLE.md#先自己试)。macOS 上还需要 Swift 和 Apple Vision。两张页面都在后台的隔离浏览器里，系统鼠标保持原位。

```sh
node tools/cue-choice/row-practice.cjs --screen
```

一张 Canvas 画出名称和日期，另一张页面显示可撤销的预览开关。选择器拿到指令和来源 PNG 识别出的行。目标开关的标签另做一次截图定位。脚本教师在需要时选择名称，原生控件读数模拟开关教师。宿主核对授权，操作结束后才对照原始数据检查每个单元格、选中的目标、浏览器点击及全部开关状态。

- **第 3 次**。同样的文字换行。系统重新从当前图找单元格，恰好每个单元格都能用已有文字解释。选择器仍要问代理，因为“选第一行”和“选最早日期”第一次给出不同答案。
- **第 6、7 次**。新名称和新日期都没见过。来源表仅两个表头可复用。需要重新识字，选哪一行和判断开关状态都可以在本地完成。
- **第 8 次**。日期调换位置，指令反转为选最晚日期。文字即使能复用，目标仍要重新决策。

`source OCR` 表示这次整表识字，`source cache` 表示每个文字块都命中。分数的分子是已知块数量，分母含表头。标记只描述来源表，目标面板独立定位。只要有一个陌生块就重读整表，并与已知块交叉检查。已知块的像素摘要绑定列、表头或正文身份、尺寸、底色与完整文字区域，允许换行。只有接受的请求才会把新块记在内存中。每个读取器最多保留 256 项，关闭清空。复用识字结果不能纠正第一次误读。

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

`wallMs` starts at the call to the screen adapter and includes initial capture and parsing, planning, state observation and final checks. It excludes page setup, switching, drawing and external scoring. The source read consumes the input budget before the remaining time is passed to the destination pilot. `sheet.initialMs` measures the first read and its confirmation. Destination timing starts later. Practice timings do not establish an end-to-end speedup over a live model.

License · MITNC-1.0
