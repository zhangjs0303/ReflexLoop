# 只给表题，先看代理认出了什么 / Inspect a table by caption

[English](#english) · [重开浏览器 / Reopen](DRAFT-MEMORY.md) · [草稿表格](DRAFT-TABLE.md) · [截图代理](DRAFT-VISION.md) · [测试](../../test/draft-discovery.test.cjs)

已有一个能选行的代理。换一张普通 HTML 表，开发者还要告诉它表格 ID、哪列是名称、哪列是复选框吗？在下面这种窄范围的页面里，调用方只需指定可信表题。识别列和学习选择是两步。前一步读 HTML，后一步才观察代理的选择。

## 在本机看八次选择

在已安装 Playwright 和 Chromium 的仓库根目录执行。每次启动都会从零开始，示例先移除表格 ID。

```sh
node tools/cue-choice/draft-practice.cjs --discover
node tools/cue-choice/draft-practice.cjs --discover --direct --trace
```

第一条命令打印识别出的列。前两次第一行刚好最早，直到第三次才有证据排除“总选第一行”。再看两次不同输入，才允许在第 6、7 次本地选择。第 8 次任务改为最晚，回到脚本教师。第二条命令逐次请教师选择。两条命令都会独立核对每行的最终状态。

macOS 上可再用 `--discover --ocr --trace` 检查截图路径。只有示例教师知道如何读这张送货表和排序日期。识别表结构的代码无需这些名称。两种示例都不访问在线模型，无法测量大模型的净提速。

## 先只读，再决定是否接入

下面的函数接收调用方已打开的 Playwright 页面和来自可信任务队列的表题。先调用 `inspectDraftTable`，它在本机读取行和校验数据，只返回列名、类型和行数。它不截图、不问代理、不点击、不建立选择记忆。

```js
const {inspectDraftTable, attachDraftTable} =
  require('./tools/cue-choice/playwright/index.cjs');

async function connectDraft(page, caption, owner, agent) {
  const report = await inspectDraftTable({page, caption});
  if (report.status !== 'ready') return report;
  if (await owner.allowsReversibleDraft(page, caption, report.mapping) !== true)
    return {status: 'handoff', reason: 'not-authorized'};

  const draft = await attachDraftTable({
    page, caption, discover: true, expectedMapping: report.mapping,
    reversibleDraft: true,
    decide: (task, opts) => agent.chooseLabel(task, opts),
    approve: (task, goal, opts) => owner.allowsChoice(task, goal, opts)
  });
  return {status: 'connected', draft};
}
```

`owner` 和 `agent` 是调用方提供的权限策略和只读决策器。拿到 `connected` 后，同一实例逐次执行 `await draft.run({instruction, on: true, reuseChoice: true})`。遇到 `handoff` 停下交还控制，遇到 `inspect` 先独立检查实际效果。结束时用 `finally` 调用 `await draft.close()`。换账号、业务或权限要关闭原实例。

- 固定表题时单独传 `caption`。省略时用每次的可信指令精确匹配表题。不要从页面自行获取任务授权。
- 传入原样的 `expectedMapping` 可从第一次请求起检查结构。省略时，首次有效结构自动锁定。可换行名、行数和列序。列名、角色或数据类型变化会停止。新请求仍会重新读表。相同表头背后的业务变化可能无法察觉。
- `approve` 在教师或本地选出目标后执行，第三个参数包含 `signal` 和 `mapping`。只有返回 `true` 才允许操作。省略回调就允许操作表中任一通过检查的行。若要限制截图或数据外发，必须在决策之前单独授权。
- 截图代理可按[图像接入说明](DRAFT-VISION.md)把 `decide` 换成 `decideFromImage` 并明确授权截图。定位和核对仍然依靠 DOM。不要同时传入手工列配置。

## 哪些表可以读

只对可信、无外部副作用、可撤销的草稿启用。表格要完整可见，有唯一匹配的原生表题、一行表头、一个表体和 2–16 行数据。每行同一列恰有一个独立原生复选框。不能放在提交表单里。

优先用行表头 `th scope="row"`、复选框的精确 `aria-label` 或同一行内唯一的 `aria-labelledby`。有冲突就停。没有完整语义标记时，必须只有一列每行都含文字且不是布尔值。纯数字名称需每行有明确标记。其余 1–8 列各自只允许一种类型，包括安全整数、ISO 日期、布尔值。

| 返回原因 | 如何理解 |
| --- | --- |
| `draft-table-ambiguous` | 缺少唯一表题、存在隐藏副本或表的语义标记超出支持范围 |
| `draft-columns-ambiguous` | 复选框或行名称列无法唯一识别 |
| `draft-mapping-changed` | 当前有效列结构与已锁定的结构不同 |

浏览器使用原生 DOM 的 `click()`。这条路径不控制系统鼠标，不适用于游戏画布、付款、提交、权限变更或不可信网站。勾选核验只说明浏览器状态符合计划。是否选对业务对象仍取决于代理和独立的业务检查。

## English

Run the commands above with Playwright and Chromium installed. The fixture removes the table ID before every session. The first command learns from a scripted teacher. The second always asks it. Add `--ocr` on macOS to use an Apple Vision reader and a fixture-specific date sorter. Neither demo measures the latency of a live model.

The owner supplies an exact caption and a trusted Playwright page. The read-only inspection validates visible rows locally, returning column names, types and row count. It takes no screenshots, makes no decisions and changes no controls. The code above expects an owner policy and an agent that returns one exact row label. Only connect a reversible draft with no external effects.

Supply the original `report.mapping` to check the first request too. Otherwise the first valid layout pins the column roles, names and types. Reordering columns or changing rows is fine. Omit `caption` only when each trusted instruction doubles as the caption. Never combine discovery with explicit column settings. A repeated header cannot reveal a hidden change in business meaning.

Use the same connected instance for successive `draft.run({instruction, on: true, reuseChoice: true})` calls. Stop on handoff. Review possible effects after inspect. Close in a finally block and start over on account or permission changes. Optional approval runs after selection and gets the mapping in its third argument. It cannot authorize earlier image capture or data sharing. Follow the [image guide](DRAFT-VISION.md) for those decisions.

The adapter requires one visible flat native table with a unique caption, one header row, one body, 2–16 rows and one standalone checkbox per row in the same column. Hidden duplicate captions also block discovery. Row headers and accessible checkbox names must agree. Without complete markup there must be one unambiguous text column. Numeric labels require explicit evidence on every row. The remaining 1–8 columns each contain safe integers, ISO dates or Boolean flags of one consistent type.

Discovery reads the DOM even with an image agent. Browser activation uses DOM click and verifies checkbox state. This cannot prove business correctness or support a canvas, untrusted page, submission or external transaction.

MITNC-1.0
