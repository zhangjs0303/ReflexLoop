# 从已核验的选择里学会挑哪一行 / Learning which row to choose

[English](#english) · [开关与接入 / Switch pilot](../switches/MUSCLE.md) · [选择器源码 / Selector](../../row-habit.cjs) · [离线演示 / Demo](../../row-practice.cjs)

先给代理四个服务和各自的到期日，要求它打开最早到期那一项的预览。头两次最早到期的碰巧都是第一行 API。下次最早日期挪到第四行，或者换一张完全陌生的表，代理凭什么知道该选谁？

[Python 多任务版本 / Retain independent rules across instructions](PYTHON-ROWS.md)

[直接读取并勾选普通 HTML 草稿表格 / Native draft checkboxes](../drafts/DRAFT-TABLE.md) 支持网页内的原生复选框，无需截图识字。

可选的[双屏截图模式 / Two-screen input](SCREEN-ROWS.md)可以从一张 Canvas 截图提取任务表，再定位另一页的开关。

## 在本地看一次

复用 [Playwright 安装步骤](../switches/MUSCLE.md#先自己试)，从仓库根目录执行其中一条命令。运行时只打开隔离的无头 Chromium，不接账号、不动系统鼠标。

```sh
node tools/cue-choice/row-practice.cjs
# macOS, with Apple Vision for the switch labels
node tools/cue-choice/row-practice.cjs --pixels
```

脚本教师在输入的任务表里挑名称，原生控件读数模拟视觉教师。以上两条命令的日期来自上游表格，截图 OCR 只负责开关名称。练习页在执行前检查权限，执行后才独立算出正确答案，核对实际点击、目标状态和其他控件。两个教师都没有调用在线模型。

| 读哪一行输出 | 发生了什么 |
|---|---|
| 1–2 | 固定选 API、选第一行、选最早日期都说得通。第二次已开启，不重复点。 |
| 3 | 日期改成 5、4、3、1 号，代理选了第四行 VPN。只剩按最早日期选择。 |
| 4–5 | 系统提前预测，代理独立作答。两个新输入的目标名称和行号都不同，预测都对才可复用。 |
| 6–7 | B、C 换了标签和布局。选目标和操作开关都走本地路径，仍需核对完整列表、权限和结果。 |
| 8 | 指令从最早改成最晚。旧选择规则立即清空，代理重新选，已经练会的开关仍由本地操作。 |

`choice.source` 表示这一次谁选了名称，`route` 表示谁判断开关状态。两者可以不同。`choice.rule` 显示最后一个候选的操作和字段。只剩一个候选仍要看 `choice.stage` 是否为 `ready`。

## 接入已有代理

适用范围为独占、可撤销的预览页。调用者已有结构化任务数据，并能保证与当前界面同步。若任务就是一条已知的日期排序规则，直接排序更简单。本模块适合代理已经在执行任务、开发者想检验哪些重复决定可以在本地复用的情况。

```js
const {createRowHabit} = require('./tools/cue-choice/row-habit.cjs');

// pilot is an attached Playwright or Watch switch pilot. Keep one habit
// per authorized session. owner and agent are supplied by your application.
const habit = createRowHabit({
  pilot,
  revision: () => owner.taskRevision(),
  decide: (task, {signal}) => agent.chooseExactLabel(task, {signal}),
  approve: (task, goal, {signal}) => owner.allowPreview(task, goal, {signal})
});

async function preview(snapshot) {
  const result = await habit.run({
    task: snapshot, reuseChoice: true, allowLocal: true,
    timeoutMs: 30000, dispatchWithinMs: 15000
  });
  return result; // handle handoff, inspect and pendingHost before continuing
}

// Example complete snapshot for a panel with exactly three choices
const snapshot = {
  revision: 8, instruction: 'Enable the earliest preview', on: true,
  rows: [
    {text: 'North', values: {due: '2026-08-17'}},
    {text: 'West',  values: {due: '2026-08-12'}},
    {text: 'East',  values: {due: '2026-08-15'}}
  ]
};
```

- `revision` 是同步读取的非负安全整数。任务、顺序、值、授权或指令变化时立即递增。不要把旧快照配上新版本。每张表 2–16 行，名称逐字对应完整控件集合。每行同样的 1–8 列，可用布尔值、安全整数、严格的 YYYY-MM-DD 日期。不要传正确答案、排序名次或隐藏状态。
- `decide` 返回一个表内的完整名称，或放弃。`approve` 对每次选择独立检查，只有严格返回 `true` 才放行。内置定位器另行核对可见控件、授权和操作后果。只有当前宿主能判断业务语义，普通的权限检查不能保证选对。
- `reuseChoice` 允许本地选目标，`allowLocal` 允许本地判断开关，默认都关闭。两者关闭时仍可从成功的代理请求学习。可以先只开后者，观察 `habit.counts()`。
- `handoff` 交还上游，不自动补点。`inspect` 或 `pendingHost` 需要结束复用，独立核实结果。空闲时先 `habit.close()` 再 `await pilot.close()`。只保留当前上下文的内存记录，切换账号或授权策略时重建两者。开关图案的可选存储不会保存表格和选择规则。

## 可以学到什么

候选由数据列的类型枚举产生。包括固定名称、固定行、唯一布尔匹配、整数或日期的最小值与最大值，以及按一个布尔条件筛选后再比较。固定名称和位置仅用于排除巧合，永不晋升。指令按原文隔离，系统不解析它的语言含义。没有生成或执行模型提供的代码。

只有代理选择、宿主放行且执行器完成核验的请求，才提供学习证据。相同值表改标签、换版本不能充当新核验。并列极值或筛选为空时，该比较规则放弃预测。当前没有唯一预测时由代理接手。连续五次本地选择后强制代理抽查。反例淘汰所有候选、明确否决、待检查的输入或记忆达到上限后遇到第 257 个不同的教师样本，当前规则停止晋升。指令、目标开关值、字段类型或字段名称变化都会重新开始。

两个核验样本只是启用条件。一个没在候选库里的规则也可能同样解释所有历史。例如“下周前只选最早到期项，之后一律选预算最高项”。当任务依赖未提供的上下文时，请保持代理决策。演示只能检查工程路径，无法证明真实模型加速、业务正确率或任意工作流的泛化。

## English

Run one of the commands above from the repository root. The offline Chromium preview uses a scripted planner and a native checkbox reader. Dates are structured inputs from the caller. The optional macOS OCR reads screen labels only. An independent scorer checks the resulting state and trusted input events after execution. No online model is called.

The first two decisions fit a constant name, a fixed slot and the earliest date. A later decision rules out both shortcuts. Two new independent planner decisions with different target names and positions must confirm the sole remaining rule. On the new panels both routes may be local. Reversing the instruction resets the choice learner while retaining the visual skill. Inspect `choice.source`, `choice.rule`, `choice.stage` and `route` separately.

Use the JavaScript example with a trusted Watch or Playwright pilot and a complete, revisioned snapshot. The host must synchronously advance a nonnegative integer revision whenever the task changes. Supply 2–16 unique labels matching the entire control set and 1–8 consistently typed fields per row. Boolean, safe integer and valid ISO calendar dates are supported. Never supply an answer column. Return an exact label from `decide`. The independent `approve` callback must return true on both routes. Scope checks alone cannot establish semantic correctness.

Only unique Boolean matches and extrema, optionally filtered by one Boolean field, can activate. Names and slots compete during learning. Ties or missing winners return to the planner. Local choices cannot confirm themselves. The sixth consecutive choice requires a planner audit. The two opt-ins default to false. Keep one instance per exclusive reversible preview session. Stop on a handoff. Inspect unresolved effects independently. Do not retry automatically. Close the habit and the pilot separately. The selector is in memory only and ignores language meaning beyond exact instruction identity. This bounded hypothesis class cannot learn arbitrary tasks or establish live speedups.

License · MITNC-1.0
