# 从已有代理的点击学习 / Learn from your agent’s clicks

[English](#english) · [多步操作 / Routines](DRAFT-ROUTINE.md) · [单选组 / Radio groups](../drafts/DRAFT-RADIO.md) · [Python 示例](../../observe_agent.py) · [支持的页面](../drafts/DRAFT-TABLE.md) · [规则学习](../rows/ROWS.md) · [Python 测试](../../test/test_observe_agent.py) · [Node 测试](../../test/observe-agent.test.cjs)

已有代理会自己在网页上勾选草稿项。让它照常点一次，ReflexLoop 观察浏览器里哪个复选框变了，再由宿主确认这一步是否值得学习。熟练后，用当前表格重新算出目标，交给宿主放行，省去调用原代理的步骤。代理无需返回行名，也不用事先录制示范。

**适用范围**　仅限你控制的独占、可撤销、无外部副作用的原生 HTML 草稿复选框。原代理对自己的输入仍有完整控制权。只有在宿主已经允许它完成这一步、能限制其工具权限、等它执行结束时才开启旁观。若要求每次输入都经过 ReflexLoop 事前核准，选用[只返回候选的接口](../drafts/PYTHON-DRAFT.md)。

## 在本机运行

使用 Node、Python 3.10+、Python Playwright 和 Chromium。脚本打开离线无头页面，使用本地排序逻辑模拟已有代理，不连接模型。最后一条命令为每张表重新启动 Node 工作进程，使用临时私有目录，需要 macOS 或 Linux。加 `--trace` 可保存逐页 JSON。

```sh
python3 -m pip install playwright==1.60.0
python3 -m playwright install chromium
python3 tools/cue-choice/observe_agent.py --direct
python3 tools/cue-choice/observe_agent.py
python3 tools/cue-choice/observe_agent.py --restart
```

| 页 | 操作 | 验收 |
| --- | --- | --- |
| 1–4 | 原代理从有资格的项中选最高分 | 每页一次浏览器信任的鼠标点击。核对新的行名、排序、资格和分数 |
| 5 | 原始最高分没有资格。本地选第 4 行 | 操作前核准，原代理没有运行 |
| 6 | 数据相同，指令改成最低分 | 原代理选第 2 行，重新学习 |
| 7 | 回到最高分，表里只剩三行 | 本地使用新值，选第 2 行 |

直通时七页都由代理执行。启用复用后，原代理执行五页，本地执行两页。两组都点击七次。浏览器上报的 isTrusted 用来区分 Playwright 鼠标事件和本地 DOM 激活，无法证明操作者是人类或大模型。脚本执行次数不能换算成在线耗时或成本。

## Python 接入

下面的 agent 已能操作当前 Playwright 页面，policy 由应用提供。每个任务在调用 run 前先检查页面和原代理的全部权限。切换账号、代理、工作流含义或可操作范围时需更换会话和存储域。

```python
from reflexloop_draft import DraftSession

async def drive(queue, agent, policy):
    async def step(instruction, on):
        await agent.one_checkbox_action(instruction, on)

    async with DraftSession(
        scope=policy.workflow_version, authority=policy.current_owner,
        reversible_draft=True, agent_owns_input=True, agent_step=step,
        verify_observed=policy.verify_finished_action,
        approve=policy.allow_local_choice,
    ) as session:
        async for page, caption, instruction in queue:
            if await policy.allow_agent_step(page, caption, instruction) is not True:
                return {"status": "handoff"}
            result = await session.run(
                page, caption=caption, instruction=instruction, on=True, reuse_choice=True,
            )
            if result["status"] not in ("changed", "already"):
                return result
    return {"status": "done"}
```

- agent_step 接收指令和目标勾选状态。当前页面由调用方绑定。等待一次实际鼠标操作结束，禁止后台再派发后续输入。返回值会被忽略。已有代理处理截图、网络与模型的行为由它自己的宿主管理。
- verify_observed(task, goal, mapping) 在已发生的动作后运行。approve(task, goal, mapping) 在本地选择执行前运行。两个异步回调都必须只读，返回布尔值 True 才接受。行名与最终状态只能证明选了哪行，业务正确性仍由宿主检查。
- 旁观时必须看到一次可信的主鼠标按下，以及同一目标的 click、input、change。动作后和宿主核验后都复查页面。零次点击、重复点击、脚本触发、表格被替换、误点、核验失败或外部执行结果不明时，应检查实际页面。已经满足条件时原代理若静默跳过，观察者无法推断目标，请使用返回候选的接口。
- inspect 表示停手并检查，不能自动补点。外部回调若忽略取消信号，仍可能继续操作。超时或取消后由宿主停止它并确认输入已结束，再决定如何恢复。已开启存储时，未核准的外部操作会让记录进入待检查状态。
- 学习和保存沿用[草稿表格记忆](../drafts/DRAFT-RESTART.md)。规则只有在候选唯一且两次独立核对通过后才可本地运行。重开后读取已核验的草稿记录，跨页仍逐次审批。此路径与双屏开关记忆各自维护记录。

## English

The agent keeps its own mouse tool. Run one already authorized action on an isolated, reversible HTML draft table. The adapter infers the row from browser events and verifies the other checkboxes. Your application checks the business outcome after the action. A learned choice still needs pre-approval on every local use. No label response or recorded human demonstration is required.

Use the shell commands above for a seven-page offline walkthrough. The simulated agent reads visible values and uses Playwright to check one box. It acts on pages 1–4 and 6. Local DOM activation handles pages 5 and 7. The direct route uses the agent on every page. Both produce seven clicks. The example measures routing and effects only. It does not measure a live model.

The Python example above expects your own agent and policy. Bind the agent to the same page. Use a new session and storage domain on changes of account, authority, agent or task semantics. For Node, keep the same memory owner across authorized pages and release each adapter.

```js
const {attachDraftTable, createDraftMemory} = require('./tools/cue-choice/playwright/index.cjs');

async function processQueue(queue, agent, policy) {
  const memory = createDraftMemory();
  try {
    for await (const {page, caption, instruction} of queue) {
      if (await policy.allowAgentStep(page, caption, instruction) !== true)
        return {status: 'handoff'};
      const client = await attachDraftTable({
        page, caption, memory, scope: policy.version, discover: true,
        reversibleDraft: true, agentOwnsInput: true,
        agentStep: ({instruction, on}, {signal}) => agent.oneClick(instruction, on, signal),
        verifyObserved: (task, goal, {mapping}) => policy.verify(task, goal, mapping),
        approve: (task, goal, {mapping}) => policy.allow(task, goal, mapping)
      });
      try {
        const result = await client.run({instruction, on: true, reuseChoice: true});
        if (!['changed', 'already'].includes(result.status)) return result;
      } finally { await client.close(); }
    }
    return {status: 'done'};
  } finally { memory.clear(); }
}
```

Use only with trusted, exclusive pages where every permitted action is reversible and has no external business effect. The observing adapter cannot prevent or undo an external action. The caller must authorize and constrain the existing agent beforehand. Its callback must await one real primary mouse action, respect cancellation and leave no queued work. External screenshot and network policies remain with the caller. For pre-approval of every input use [the proposal interface](../drafts/PYTHON-DRAFT.md).

Both policy callbacks must be read-only and return strict booleans. A trusted pointer down, click, input and change must identify one checkbox. The renderer checks document stability, control identity, desired state and untouched peers. The business verifier must still check the choice. Missing input, an already satisfied external step with no click, extra actions, simulated clicks, unexpected mutations or uncertain effects require inspection. Do not retry or assume cancellation stopped the agent. Stop any remaining external input and inspect the page first.
