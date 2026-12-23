# 同一张表，换个起点 / Learning from the current selection

[English](#english) · [跨工单复用 / Record URLs](../drafts/DRAFT-RECORDS.md) · [完整示例](../../relative_agent.py) · [单选组](../drafts/DRAFT-RADIO.md) · [旁观已有代理](OBSERVE-AGENT.md) · [筛选规则](../../row-habit.cjs)

指令是“从当前位置往后找下一条合格项”。表格中第 1、2、4、5 行合格。当前选中第 1 行时，应选第 2 行。起点改成第 2 行时，应跳过第 3 行，选第 4 行。数据、行序和指令都没有变。

## 自己跑八步

按 [Python 说明](../drafts/PYTHON-DRAFT.md) 安装 Node、Python 3.10+、Python Playwright 和 Chromium。在仓库根目录运行。后两条在每页重新启动 Node 工作进程，使用临时存储，要求 macOS 或 Linux。可加 `--trace` 输出 JSON。

```sh
python3 tools/cue-choice/relative_agent.py
python3 tools/cue-choice/relative_agent.py --restart --direct
python3 tools/cue-choice/relative_agent.py --restart
```

| 步骤 | 界面与动作 | 允许复用时 |
| --- | --- | --- |
| 1–2 | A 表，1→3、3→4 | 代理执行。换起点后答案改变，候选从五个缩到一个 |
| 3–4 | 换 B、C，2→3、4→6 | 两次先预测、再核对代理的实际点击 |
| 5–6 | 新表 D，1→2、2→4 | 本地在每次重新读取的表格上计算 |
| 7–8 | D 表从第 4 行出发，先往前找再往后找 | 反向时代理选第 2 行，恢复原指令时本地选第 5 行 |

三次本地操作仍需通过宿主授权。模型调用为零。已有代理是直接读取可见内容并操作鼠标的离线 Playwright 脚本，不能据此推算在线速度或准确率。

## 学到了什么

启用后会枚举有限的候选规则。next、previous 按表格行序前后寻找，higher、lower 按数值或 ISO 日期寻找严格大于或小于当前值的最近一项。每种规则都可以带一个布尔字段过滤条件。第一个候选不合格时继续寻找。不会从末尾绕回开头，数值结果并列时不在本地任选一个。固定名称、固定位置、最小值、最大值等解释也参与筛选。

每条核验通过的代理动作都会淘汰无法解释它的候选。只有同时满足这些条件才可本地选择。

1. 同一条指令、同一组行名、顺序与字段值，观察到两个不同的起点和两个不同的正确落点。日志中 contrast 为 true。此处的正确由宿主核验决定。
2. 只剩一条相对规则。后续两次核验要求输入未重复，两张表的值有变化，起点位置、目标位置和目标名也要不同。只改名或版本号不能替代这些条件。
3. 当前输入有唯一预测，未到连续五次本地复用后的抽查点，宿主确认允许替换旧选项。遇到歧义会询问代理。核验分歧会冻结规则，可能已经发生的外部操作需人工检查。

## 接入

先满足 [单选组的约束](../drafts/DRAFT-RADIO.md)。在该页的 Python 构造器中增加 `relative_choice=True`，或在 Node 的 attachDraftTable 中增加 `relativeChoice: true`。两者都要求显式指定原生单选组，目标状态为选中。无须指定哪个字段或哪条移动规则是正确答案。

- 结构化提议和验收回调可从 task.previousSelection 读取当前行名，Python 使用 task["previousSelection"]。已有代理旁观模式仍让代理直接看页面。选择和授权前后都以本次页面快照核对起点。
- 只使用可信且独占的可逆草稿。选择器使用 HTML 表格行序，要求它和可见顺序一致。过滤条件限于一个布尔字段，学习器不会生成任意代码。超出范围的任务继续由原代理处理。原代理如没有可执行动作，宿主应主动停止并确认状态。
- 新模式默认关闭，和普通单选记忆隔离。为每个账号、模式、策略和教师使用独立存储目录。历史记录保存匹配投票与摘要，仍按敏感数据管理。切勿把这些摘要当作匿名化数据。

## English

Enable relative_choice=True in the [Python radio example](../drafts/DRAFT-RADIO.md) or relativeChoice: true in the Node adapter. Require an explicit native radio group and on=true. The host opts into state-dependent learning without specifying a winning rule. Structured agents receive task.previousSelection. Observed agents keep their own mouse tool.

The candidate set includes movement in HTML row order and the nearest strictly higher or lower value in a numeric or ISO date column. Each can optionally filter by one boolean field. Unavailable or tied predictions cannot dispatch locally. There is no wraparound. The owner must ensure the displayed and DOM orders agree.

A verified pair must have identical row labels, order, data and instruction but different origins and destinations. One surviving movement rule must then pass two fresh checks on different data, starting positions, target positions and target names. Local proposals require owner approval. Five consecutive local uses trigger another audit. A disagreement freezes the rule. Inspect any uncertain external input before resuming.

The offline commands use fresh Chromium documents and a scripted Playwright agent. Steps 5 and 6 hold the new table and instruction fixed while moving the selection. Steps 7 and 8 hold the new table and selection fixed while changing the instruction. The direct route uses eight agent actions. The adaptive route uses five agent actions and three local activations even when the Node worker restarts each time. There are no live model calls.

Use only trusted, exclusive, reversible drafts. Keep the mode, policy, account and agent scoped to separate storage. Stored votes and fingerprints are sensitive. This bounded program family cannot identify arbitrary policies or establish general speedups.
