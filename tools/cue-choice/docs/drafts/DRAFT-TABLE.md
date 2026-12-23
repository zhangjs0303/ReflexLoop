# 让代理从普通表格里学会挑选 / Learn a choice on an HTML table

[English](#english) · [单选组 / Radio groups](DRAFT-RADIO.md) · [旁观现有代理 / Observe agent](../workflows/OBSERVE-AGENT.md) · [Python](PYTHON-DRAFT.md) · [重开浏览器 / Reopen](DRAFT-MEMORY.md) · [自动识别列 / Discover columns](DRAFT-DISCOVERY.md) · [学习规则](../rows/ROWS.md) · [适配器](../../playwright/draft-table.cjs) · [示例](../../draft-practice.cjs)

以可撤销的送货预览为例。前两批最早日期碰巧都在首行。第三批换到第四行。代理做过几次选择后，本地规则能否处理新名称、不同的行数和调换过的列？

[改用已有视觉代理 / Connect a screenshot agent](DRAFT-VISION.md)

## 本机试用

在安装了 Playwright 和 Chromium 的仓库根目录执行。无需 Apple Vision 或密钥。

```sh
node tools/cue-choice/draft-practice.cjs --direct
node tools/cue-choice/draft-practice.cjs
```

两条命令使用同一组八张表。直通模式每次都请脚本教师选择，仍在旁观学习。复用模式允许本地选择。第 6、7 项换成新名称，第 7 项还调换了列的位置。第 8 项改为最晚日期，应该重新问教师。示例会独立核对每个复选框的最终状态。

加 `--trace` 输出 JSON。`calls` 计脚本教师决策次数，`decisionMs` 是它实际占用的时间。`wallMs` 包含从读表到最后核验，页面创建、示例换表和外部评分另计。脚本只做日期排序，没有真实模型调用或模拟等待。少调用教师不一定能缩短这段示例的时间。

## 接到自己的代理

只用于你有权操作、已确认没有外部副作用的草稿页。勾选就会发送、保存到服务器、付款、变更权限或触发其他业务操作的页面不适用。无需更改页面源代码，也无需服务端锁或宿主提供正确行、点击位置与效果回调。

```js
const {attachDraftTable} = require('./tools/cue-choice/playwright/index.cjs');

// page, agent and requests belong to the calling application.
const draft = await attachDraftTable({
  page, tableId: 'queue', labelColumn: 'Delivery', checkColumn: 'Preview',
  reversibleDraft: true,
  decide: (task, {signal}) => agent.chooseExactLabel(task, {signal})
});

try {
  for await (const request of requests) {
    const result = await draft.run({
      instruction: request.instruction, on: true, reuseChoice: true,
      signal: request.signal, dispatchWithinMs: 30000
    });
    if (!result.choice?.accepted) break;
    console.log(result.choice.source, result.status, result.wallMs);
  }
} finally {
  await draft.close();
}
```

- `decide` 收到当前指令、期望开关值、修订号和可见行。每行含名称 `text` 和数据 `values`。仅返回一个完整名称。教师应只读，无权点击。可选 `approve(task, goal, {signal})` 对每次选择独立表决，只有 `true` 才放行。省略时表示允许在指定草稿表内操作任意通过检查的目标。
- `reuseChoice` 默认关闭。开启后沿用现有候选消歧、两次不同输入的旁观核验和定期复查。默认只保留当前实例的一条任务记忆，换指令会重置。传入 [memory 和 scope](DRAFT-MEMORY.md) 后可跨页面分别保留多个任务的进度。切换账号、业务域或权限时关闭并重建。任务过期时由宿主撤销信号，已经交给浏览器的输入可能生效。
- 默认要求表格的可见 `caption` 与指令逐字相同。如果表题固定，可在构造时传入 `caption` 指定预期表题，再从可信任务队列传入指令。不要把网页任意文字当作任务。
- 手动配置模式要求唯一表格 ID、单行 `thead`、一个 `tbody`、2–16 行、无合并单元格。名称唯一，操作列是独立的原生 checkbox。其余 1–8 列分别是同型安全整数、ISO 日期或小写 true / false。表头和数据单元格只含可见纯文本。整张表都要在视口内。页面需已完成渲染和首次调整大小。
- 每次操作前后会暂时观察整个文档的 DOM 变动及输入、滚动、焦点和缩放等事件。比较标签、行数据、元素身份、位置、复选框状态和当前页面地址。浏览器在一次同步调用内重查并调用原生 `click()`，随后检查事件、预期状态及所有其他行，再跨一次浏览器调用复查。已符合目标时只核验，点击数为零。
- 这是程序触发的 DOM 激活，点击事件的 `isTrusted` 为 false。要求物理指针、依赖悬停或使用自绘控件的应用不适用。原有[像素操作路径](../switches/MUSCLE.md)的独占要求保持不变。
- `handoff` 表示放弃本次请求。`inspect` 表示暂停此实例，独立检查结果，不补点。`dispatched` 为 null 表示浏览器是否收到输入未知。派发期限约束发起动作，不能中断已经在浏览器执行的代码。观察无法排除稍后发生的异步效果、未引起 DOM 变动的短暂变化或未显示的业务语义变化。

## English

Run both commands above in a Playwright checkout. The direct path always requests a scripted decision. With reuse enabled, steps 6 and 7 can use the learned choice despite new names and reordered columns. Step 8 changes the instruction and calls the teacher again. Append `--trace` for per-request JSON. The exercise uses an offline Chromium page and no model. Timing excludes page setup, changing examples and independent scoring.

Use the example only for a trusted, reversible draft where toggling cannot submit, persist externally or cause other business effects. The agent receives visible structured rows and returns one exact label. Optional `approve` can veto any decision. Omitting it authorizes all checked targets within this draft. Keep the planner read-only. Close the session on account or policy changes. Supply a cancellation signal for a superseded request.

Use a visible caption matching the instruction or pin a constant caption at attachment. The uniquely identified table needs one header row, one body, 2–16 visible rows, a unique text label per row, a native checkbox column outside forms, and 1–8 typed columns of safe integers, ISO dates or booleans. Use plain cells and a settled viewport. Only enable local choice with `reuseChoice: true`.

The adapter watches the document during the request. It compares the current rows, identities, geometry and states again in the same renderer turn as DOM activation. The resulting click event has isTrusted set to false. No OS or Playwright mouse is involved. It checks the native events and all states, then confirms again across a browser round trip. An already satisfied goal does not activate the control. No host freeze is required here. The pixel adapter retains its original requirements.

A handoff declines the request. On inspect, stop and independently review any possible effect. A null dispatch indicates uncertainty. Never blindly retry. An abort cannot recall an issued browser operation. Temporary non-DOM changes, hidden application semantics and future asynchronous effects remain outside this check.

License · MITNC-1.0
