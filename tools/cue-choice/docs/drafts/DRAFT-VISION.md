# 让现有看图代理选择表格行 / Connect a screenshot agent

[English](#english) · [Python × DeepSeek Harness](PYTHON-HARNESS.md) · [Python](PYTHON-DRAFT.md) · [重开浏览器 / Reopen](DRAFT-MEMORY.md) · [自动识别列 / Discover columns](DRAFT-DISCOVERY.md) · [支持的网页](DRAFT-TABLE.md) · [选择规则](../rows/ROWS.md) · [图像适配器](../../playwright/draft-visual.cjs)

当代理还没学会、遇到歧义或需要抽查时，才取图问它。代理按图挑选，本地核对提案并操作。熟练时，同一套本地规则直接读取网页中的新值并选择，不再截图。**这是混合路径。** 代理只收到图像和指令，本地学习器还能读取标准 HTML 表格的可见结构。

## 先在本机看一遍

在有 Playwright、Chromium、Swift 和 Apple Vision 的 macOS 上，从仓库根目录运行。两条命令只用隔离的合成网页。无需账号，不访问在线模型。

```sh
node tools/cue-choice/draft-practice.cjs --ocr --direct
node tools/cue-choice/draft-practice.cjs --ocr
```

两组的教师都是本机 OCR 加示例日期比较脚本。脚本从裁剪图里找标题、列名、行名和日期。它只服务于示例，接入你自己的代理时无需这段逻辑。两组都从空记忆开始，直通组仍会旁观学习，但每一步都问教师。

| 步骤 | 复用模式应当发生什么 |
|---|---|
| 1–2 | 日期、第一行和固定名称都能解释选择，保留多个候选 |
| 3–5 | 排除错误规则，再核对两次独立选择 |
| 6–7 | 新行名、行数和列顺序，直接读取当前表格，本地选行，零截图 |
| 8 | “最早”改为“最晚”，再次询问教师 |

在命令末尾加 `--trace` 取得 JSON。每项 `visual.calls` 是进入看图回调的次数，`visual.captures` 是发起截图的次数，`visual.captureMs` 含页面检查和裁剪，`visual.agentMs` 记录已返回的回调耗时。`wallMs` 包含从读表到验收的整次请求，不含浏览器启动、换表和外部评分。首次 OCR 启动计时。没有向测试添加模型等待。

## 接到正在运行的代理

沿用[草稿页的限制](DRAFT-TABLE.md)。只对可信、有权截图、勾选可撤销且没有外部业务后果的页面开启。请先确认整个视口都可用于这次处理。浏览器在本机截取视口，重新编码表格矩形后才交给回调。表内所有可见内容、标题及重叠绘制都可能进入图片。裁剪无法保证保密。使用远程教师前还需确认图片和任务都允许外发。

```js
const {attachDraftTable} = require('./tools/cue-choice/playwright/index.cjs');

// page and agent belong to the host. The agent only proposes one answer.
const table = await attachDraftTable({
  page, tableId: 'queue', labelColumn: 'Delivery', checkColumn: 'Preview',
  reversibleDraft: true, allowScreenshots: true,
  decideFromImage: (frame, {signal}) => agent.decide(frame, {signal})
});

try {
  for await (const item of requests) {
    const result = await table.run({
      instruction: item.instruction, on: item.on, reuseChoice: true,
      signal: item.signal, dispatchWithinMs: 30000
    });
    if (!result.choice?.accepted) break;
    console.log(result.choice.source, result.visual, result.wallMs);
  }
} finally {
  await table.close();
}
```

回调第一个参数只有 `{png, width, height, goal}`，第二个参数只有取消信号。任务包含用户指令、目标开关状态、名称列和操作列的表头。没有额外的行值、候选答案、规则、正确坐标或历史图片。不允许同时传入结构化的 `decide`。不要把具有自主输入权的执行循环直接作为这个只读回调。

| 唯一答复 | 含义 |
|---|---|
| `{op:'select', text:'Lake'}` | 名称要逐字匹配唯一一行。优先推荐 |
| `{op:'click', x, y}` | 裁剪图左上角为原点的整数像素，只接受一个复选框内部的点，禁止取最近行 |
| `{op:'stop'}` | 交还控制权，不生成学习样本 |

仓库原有的 macOS DeepSeek Harness 可提供 `agent`。从源码根目录引用 `require('./vision/harness.cjs').createTargetHarness({allowScreenshots:true})`。这会在请求教师时把图片和指令交给该账户，可能产生费用。离线示例不走这条路径。只检查本机版本和隔离配置可运行下列命令。

```sh
node -e "console.log(require('./vision/harness.cjs').check())"
```

代理给出有效选择后再次检查页面并重新取图，裁剪像素变化就停止。两次截图只有第一张交给代理。执行器把提案解析成名称，保留宿主许可、页面身份、指令变化和效果复核，使用程序触发的 DOM 激活。坐标不会交给真实鼠标。即使跳过看图，仍须读取当前表格并执行这些核验。若操作结果为 `inspect` 或是否输入未知，需要独立核实，不自动重试。

## English

Use the two offline commands on macOS to compare a local Apple Vision OCR script with and without reuse. Both learn from verified choices. Only the second can skip the teacher. Steps 6 and 7 change the table. Step 8 reverses the instruction. No external model is involved. These runs do not measure a live agent's latency.

The JS example connects a read-only proposal callback. Supply exactly one of `decideFromImage` and the original structured `decide`. For image mode explicitly authorize screenshots. The callback receives a newly encoded table PNG, its pixel dimensions, the goal and a cancellation signal. It can return an exact row label, a point strictly inside one checkbox in crop coordinates, or stop. Unrecognized or stale proposals cannot supply training evidence. A valid proposal requires a second matching local crop. Only the first image reaches the agent. The host resolves the label again and uses a programmatic DOM click. A local choice reads the visible DOM and skips both screenshot calls.

Only use an authorized, trusted, reversible preview without external effects. The full viewport is captured locally. Overlapping content can enter a crop. Do not rely on clipping for confidentiality. The optional DeepSeek provider transmits the image and goal to the configured account and may incur charges. Inspect uncertain effects independently. The original mouse and pixel-only adapters keep their existing constraints.

License · MITNC-1.0
