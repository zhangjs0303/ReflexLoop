# 学会切换单选项 / Learning a radio selection

[English](#english) · [从当前项出发 / Relative choices](../workflows/RELATIVE-CHOICE.md) · [Python 示例](../../observe_agent.py) · [旁观点击](../workflows/OBSERVE-AGENT.md) · [原生表格要求](DRAFT-TABLE.md) · [Node 测试](../../test/draft-radio.test.cjs) · [Python 测试](../../test/test_radio_draft.py)

在一张预览表中，新的单选项被选中时，原来的选项会自动取消。宿主有时只允许替换某些旧值。它现在可以看到原选项和拟选项，先判断是否允许这次替换，再由本地执行。若由已有代理自己点击，宿主负责事先授权它，ReflexLoop 只旁观并请求事后核验。

## 试用

按 [Python 环境说明](PYTHON-DRAFT.md) 安装 Python Playwright、Chromium 和 Node。在仓库根目录运行。最后两条使用临时记录，要求 macOS 或 Linux。加 `--trace` 可查看逐页 JSON。

```sh
python3 tools/cue-choice/observe_agent.py --radio
python3 tools/cue-choice/observe_agent.py --radio --restart --direct
python3 tools/cue-choice/observe_agent.py --radio --restart
```

演示在每页设置一个原选项，另有一组独立的布局按钮。原代理为本地 Playwright 脚本，按当前页面的资格和分数选行。--restart 每页新开 Node 工作进程，浏览器保持运行，每页使用新文档。两种路径只在独占的离线 Chromium 中运行，无在线推理。

| 页 | 原行 → 新行 | 允许复用时由谁操作 |
| --- | --- | --- |
| 1–4 | 1→2、2→4、3→1、1→3 | 已有代理。收集并检验候选规则 |
| 5 | 2→4 | 本地。跳过最高分但不合格的项目 |
| 6 | 3→2 | 已有代理。要求从最高分改成最低分 |
| 7 | 1→2 | 本地。换三行新数据，恢复原指令 |

逐页检查原项取消、目标唯一选中、另一组保持原状态，并核对点击次数。演示所有任务都需要实际改变选项。脚本调用次数无法估计模型速度。

## 接入

保持 [Python](PYTHON-DRAFT.md) 或 [Node](DRAFT-TABLE.md) 原有宿主。传入可信的 HTML name，精确匹配，不能从不可信页面猜测允许操作的组。以下例子留在由宿主掌管同一账号和同一工作流的队列里。每个队列元素提供已授权的页面、表题和任务。代理只提议完整行名。

```python
from reflexloop_draft import DraftSession

async def preview(queue, agent, policy):
    async def allow(task, goal, mapping):
        return (mapping["radioGroup"] == "preview" and
                await policy.can_replace(task, mapping["previousSelection"], goal["text"]) is True)

    async with DraftSession(scope=policy.version, authority=policy.owner,
                            radio_group="preview", reversible_draft=True,
                            decide=agent.choose, approve=allow) as session:
        async for page, caption, instruction in queue:
            result = await session.run(page, caption=caption, instruction=instruction,
                                       on=True, reuse_choice=True)
            if result["status"] not in ("changed", "already"):
                return result
    return {"status": "done"}
```

```js
const {attachDraftTable, createDraftMemory} = require('./tools/cue-choice/playwright/index.cjs');

async function preview(queue, agent, policy) {
  const memory = createDraftMemory();
  try {
    for await (const {page, caption, instruction} of queue) {
      const adapter = await attachDraftTable({
        page, caption, discover: true, radioGroup: 'preview',
        reversibleDraft: true, memory, scope: policy.version,
        decide: task => agent.choose(task),
        approve: (task, goal, {mapping}) =>
          mapping.radioGroup === 'preview' &&
          policy.canReplace(task, mapping.previousSelection, goal.text)
      });
      try {
        const result = await adapter.run({instruction, on: true, reuseChoice: true});
        if (!['changed', 'already'].includes(result.status)) return result;
      } finally { await adapter.close(); }
    }
    return {status: 'done'};
  } finally { memory.clear(); }
}
```

- 沿用原生草稿表格的限制。单选模式要求每行一个无表单归属、可见、启用的原生 radio，组内起初恰有一个已选项。所有成员必须在同一张表内。页面中同组多出一个隐藏项也会拒绝。暂不支持自绘控件、ARIA 模拟按钮和空选择。
- 宿主显式提供 radio_group 或 radioGroup。只接受 on=True。提案或本地目标已选中时，授权通过后返回 already，不点击。省略组名时仍按复选框检查。控制类型、单选组、任务指令和字段结构分别限定经验的使用范围。
- previousSelection 表示动作前的行名。宿主可据此保留受保护的旧选项。默认规则根据表格值推断目标。依赖旧选项的任务可显式启用[相对选择](../workflows/RELATIVE-CHOICE.md)。
- 若按[旁观模式](../workflows/OBSERVE-AGENT.md)接入，需提供原代理的单步操作、事后验收和本地操作前的授权。原代理必须实际切换一次。静默跳过、点击已选项或结果不确定时停下检查。已执行的外部操作无法由观察者撤销。
- 原生执行前后核对文档、组成员和选中状态，同时检查同一文档内其他原生单选和复选的 checked 与 indeterminate。采样间一度发生又消失的属性变化可能无法检测。只适用于可信、独占、可撤销、无外部副作用的草稿应用。出现 inspect 时停止输入，人工核对当前状态，禁止自动重试。

## English

Select a different row in a trusted, reversible draft table. A native radio selection clears the previous row. The policy receives the original label in mapping.previousSelection and the proposed label in goal.text. Use the examples above with preauthorized pages belonging to one owner and workflow. The host must verify the business transition. Without an explicit group name the adapter continues to expect checkboxes.

The examples use a read-only proposal agent. For observation, add radio_group in Python or radioGroup in Node to the [existing agent adapter](../workflows/OBSERVE-AGENT.md). The external agent must have prior permission and make one real selection change. The observer cannot control or undo that input. An unobservable skip or unconfirmed effect requires inspection. A local or proposed target already selected can return already without clicking.

Specify an exact native name and on=true. Each row needs one visible, enabled, form-free native radio. The entire group must be present, with exactly one initial selection. Additional hidden group members, custom controls and ARIA substitutes are unsupported. The adapter checks membership, the selected row and other native radio and checkbox states in the document. Transient changes between checks can be missed. Use exclusive input. Do not retry uncertain actions. The default mode expects goals independent of the previous selection. For state-dependent goals enable [relative choices](../workflows/RELATIVE-CHOICE.md).

The offline walkthrough uses seven fresh documents and an independent second group. A scripted Playwright agent acts on pages 1–4 and 6. Local activation handles pages 5 and 7. With --restart a new Node worker opens on each page. No live model latency is measured.
