# 学会下一步做什么 / Learning a draft routine

[English](#english) · [多页草稿 / Across documents](DRAFT-JOURNEY.md) · [Python 接口](../../reflexloop_routine.py) · [完整演示](../../routine_agent.py) · [集成测试](../../test/test_draft_routine.py) · [逐单绑定网址](../drafts/DRAFT-RECORDS.md)

一张报价草稿里有路线、承运商和包装三张表。开始时，代理每次决定下一张表，再从这张表中选一行。ReflexLoop 分开学习两个问题。

1. 哪些表总是按同一个顺序处理？
2. 到了这张表，换一批候选项还会怎么选？

只记表的顺序和筛选规则。新工单上的行名、选中状态和数值都要重读。适用条件是同一文档中有 2–8 张同时可见、操作互不影响的原生草稿复选表。每表只选一行或取消一行。宿主须明确确认目标、权限和业务含义。不要用于自动提交、付款或依赖前一步动态更新的页面。

## 三分钟试跑

按 [Python 环境说明](../drafts/PYTHON-DRAFT.md) 准备 Node、Python 3.10+、Playwright 和 Chromium。在仓库根目录执行。每次都从空记忆开始。加 `--trace` 可以查看各单的执行者、选中内容与事件。

```sh
python3 tools/cue-choice/routine_agent.py --stepwise --direct
python3 tools/cue-choice/routine_agent.py --stepwise
python3 tools/cue-choice/routine_agent.py --stepwise --interrupt
```

三条命令均使用隔离的 Chromium、合成页面和离线脚本教师。演示里的脚本教师知道业务顺序和筛选办法。通用学习器只得到宿主允许的步骤集合、逐次决策和已核验的动作。它会从内置的有限候选中选择规则。

| 工单 | 允许复用时怎样决定顺序 | 每张表谁来选行 |
| --- | --- | --- |
| 6001–6003 | 每到一步都问脚本代理 | 脚本代理 |
| 6004 | 本地沿用已核验顺序 | 脚本代理 |
| 6005–6006 | 本地 | 本地，重新读取候选 |

直通与正常复用各完成 18 次点击。询问下一张表的次数从 18 降至 9，原代理执行点击的次数从 18 降至 12。两种回调可以由同一个大模型请求完成，不能相加推算模型调用次数。演示没有请求在线模型，不能推算提速比。

第三条命令在最后一单处理第二张表前改写第三张表的数据。只应看到第一张表的一个点击，返回 `inspect`，原会话停用。详情见输出中的 `completed`（曾核验过的步骤）、`stopped_at`（停下时正在处理的表）和 `steps`（逐步执行记录）。外部变化可能使已完成项失效，恢复前须重读整张草稿。

## 接入自己的代理

使用 [DraftSession](../drafts/PYTHON-DRAFT.md) 相同的只读选行接口，或使用[旁观已有点击](OBSERVE-AGENT.md)与[独立截图](../drafts/DRAFT-VISION.md)接口。下面是需要应用提供的接入点。宿主给出的任务集合没有执行顺序，每张表必须有唯一的表题和独立指令。工单号来自可信队列。

```python
from reflexloop_routine import DraftRoutine

async def preview(queue, agent, policy):
    async with DraftRoutine(
        goal="Preview a delivery quote",
        steps={
            "Carrier": ("Choose the highest eligible carrier score", True),
            "Packaging": ("Choose the lowest eligible packaging score", True),
            "Route": ("Choose the highest eligible route score", True),
        },
        next_step=agent.next_table,
        decide=agent.choose_label,
        permit_step=policy.allow_step,
        approve=policy.allow_choice,
        verify_complete=policy.check_quote,
        scope=policy.workflow_version,
        authority=policy.current_owner,
        record_route="https://console.test/team/blue/tickets/{id}/draft",
        reversible_draft=True,
    ) as routine:
        async for job, page in queue:
            if await policy.allow_surface(job, page) is not True:
                return {"status": "handoff"}
            result = await routine.run(page, record_id=job.id, reuse=True, within_ms=90000)
            if result["status"] != "done":
                return result
    return {"status": "done"}
```

- `next_step(goal, done, available)` 异步返回一个允许的表题。支持一次规划的代理可以改传 `plan(goal, captions)`，返回完整顺序。二者只选一个。两者均只读。移除演示命令的 `--stepwise` 即可试一次规划。
- `permit_step(prefix, index, record_id)` 每步都运行。prefix 是截至当前计划步骤的表题元组，index 从 0 开始。回调检查当前步骤能否执行，即便本地已经熟练也不能省略。`approve(task, goal, mapping)` 检查具体行。原代理自己控制鼠标时，原代理操作须预先获得授权，另传 `verify_observed` 做事后验收。旁观者不能阻止原代理已经发出的输入。
- `verify_complete(order, record_id)` 独立核对整单业务结果。以上策略函数都应为只读异步函数，仅布尔值 True 放行。宿主绑定当前页面并在每次操作期间保证独占。设置 `exact_url` 时不再传 `record_route` 和 `record_id`。
- 只有顺序一致、每一步实际改变状态、逐步及整单验收通过的三份样本才会启用顺序复用。每张表的字段值序列均需与此前采纳的样本不同。仅换行名和编号无效。顺序连续复用五单后重新问原代理。每张表的选择规则还需各自通过消歧、两次核对和周期复查。
- `reuse` 默认关闭。记忆仅驻留在当前会话。改变所属账号、任务、工作流权限或教师时重开。暂不支持单选组与跨进程多步存档。在同一文档内，标签和内容变化、导航、其他表格的勾选变化或步骤间输入都可能使操作停止。超时、取消或 `inspect` 后先检查实际页面，尤其当外部代理可能仍在运行时。禁止自动重试、从头重放或假定已回滚。

## English

A single trusted document contains two to eight fully visible native checkbox tables. The host provides an unordered set of permitted, independent draft operations. The agent names one next table at a time with next_step, or returns a permutation with plan. Row selection uses the existing structured, visual or observed agent. An order can be learned only after three independently accepted runs with the same order, real state changes and different value sequences in every table. Each table has its own rule evidence and audit schedule. After five local orders a new plan is required.

The commands above use a scripted teacher. The first two make the same 18 selections. Stepwise planning requests fall from 18 to 9 and external click actions from 18 to 12. These are distinct callbacks. No live model is called. The third command changes a future table before the second click on the last record. Only the first click should remain.

Use the integration example with an owner-supplied policy. The step permission receives the prefix including the proposed caption, its zero-based index and the trusted record ID. The final verifier independently checks the entire document. Keep the owner and document exclusive. Authorization, observation and outcome checks must still run for learned steps. An observer cannot prevent an external agent's own actions. Intermediate failures require inspection. Never blindly retry or infer rollback. This preview keeps memory in-process and does not support dependent page changes, radio groups or submission.

MITNC-1.0
