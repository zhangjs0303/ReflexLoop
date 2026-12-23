# 每单网址不同，怎么复用选择规则？ / Reuse choices across record URLs

[English](#english) · [多页草稿 / Across documents](../workflows/DRAFT-JOURNEY.md) · [多步操作 / Routines](../workflows/DRAFT-ROUTINE.md) · [Python](PYTHON-DRAFT.md) · [Node](DRAFT-MEMORY.md) · [单选示例](../../relative_agent.py) · [导航测试](../../test/draft-records.test.cjs) · [桥接测试](../../test/test_draft_records.py)

同一个队列的两张单分别在 `/teams/blue/records/8101/preview` 和 `/teams/blue/records/8102/preview`。默认模式记住完整网址，两张单分别从头学习。新模式允许宿主把路径中的一个工单号标成 `{id}`。每次只拿同一模板的历史证据学习，实际点击仍绑定本次工单的完整网址。

## 离线试用

按 [Python 安装步骤](PYTHON-DRAFT.md) 准备 Playwright 和 Chromium。使用近期 Node 版本（需支持 `URL.canParse`）。在仓库根目录运行。可加 `--trace` 输出 JSON。macOS 和 Linux 支持 `--restart`，每张单重开一个 Node 工作进程。去掉该参数即可在同一进程里练习。

```sh
python3 tools/cue-choice/relative_agent.py --records --restart --direct
python3 tools/cue-choice/relative_agent.py --records --restart --exact
python3 tools/cue-choice/relative_agent.py --records --restart
```

| 模式 | 原代理执行 | 本地执行 | 看哪一步 |
| --- | ---: | ---: | --- |
| 直通 | 8 | 0 | 即使已有证据，也逐单让代理点击 |
| 按完整网址分开 | 8 | 0 | 每条的记忆状态都是 new |
| 按工单模板共享证据 | 5 | 3 | 8105、8106 本地处理，8107 指令反转交还代理，8108 恢复原规则 |

三组都实际触发八次选择，每次核对最终选中行。每页来自 Playwright 离线拦截的合成 HTML，使用同一个脚本代理。三组在线模型调用均为零。这个例子验证了同一类任务能跨网址积累经验，无法据此估算真实模型延迟。

## 接入自己的队列

适用于受信、独占、可撤销的 HTML 草稿单选组和复选框。这里用复选框演示。调用方持有可信任务队列、只读决策代理和权限策略。页面由宿主事先打开。工单号来自任务队列，不能从当前网址反推，否则跳到另一张单时会把错单认作目标。

```python
from reflexloop_draft import DraftSession

async def preview(jobs, policy, agent):
    async with DraftSession(
        scope=policy.workflow_version, authority=policy.current_owner,
        record_route="https://queue.test/teams/blue/records/{id}/preview",
        reversible_draft=True, decide=agent.choose_label, approve=policy.allow_choice,
    ) as session:
        async for job, page in jobs:
            if await policy.allows_draft(job, page) is not True:
                return {"status": "handoff"}
            result = await session.run(
                page, record_id=job.id, caption=job.caption,
                instruction=job.instruction, on=True, reuse_choice=True,
            )
            if result["status"] not in ("changed", "already"):
                return result
    return {"status": "done"}
```

Node 在 `attachDraftTable` 中传 `recordRoute`、`memory`、`scope`、`discover: true`、显式 `approve` 和原有参数。调用 `run` 时传 `recordId`。每次载入新文档都要重新绑定适配器。每次审核可从 `mapping.recordId`（Python 为 `mapping["recordId"]`）取到本次编号。教师的结构化任务不会额外附上编号。宿主仍须检查账号、权限和页面实际内容，尤其要防止数据未加载完或网址与内容不一致。

- 模板必须是规范 HTTPS 网址。主机名用小写，至少有一个固定路径段位于唯一的 `{id}` 之前。固定路径段只允许英文字母、数字、下划线和连字符。编号是 1–32 位数字字符串或小写 8-4-4-4-12 十六进制字符串。没有通配符、查询参数、片段或结尾斜杠。只把工单号声明为可变部分，禁止用账号、工作区、权限或动作名代替。
- 编号或模板无效时拒绝请求。网址不符时返回 `draft-record-mismatch`，在读表、截屏、询问代理和点击之前停止。需要浏览器支持 Navigation API 的 `currententrychange` 事件。等待期间即使先换单又换回来，原本的本地选择也会失效。
- 已发生的点击不能自动撤销。遇到 `inspect` 时先人工核对，禁止重试。[旁观模式](../workflows/OBSERVE-AGENT.md)无法事先阻止外部代理自己发出的点击。
- 账号和权限由宿主管理。Python 的 `authority()` 应在账号或权限变化时改变返回值。Node 调用方负责在每次授权时核对所有者。更换教师、策略、业务含义或所有者要更换记忆和存储目录。

## English

By default, each full URL has its own evidence. Use an explicit HTTPS template with a single whole `{id}` segment after a fixed path segment. Keep the site, workspace and operation fixed. Literal path segments allow ASCII letters, digits, underscores and hyphens. Supply a 1–32 digit string or lowercase UUID-shaped ID from a trusted queue. Never infer it from the open tab. No queries, fragments, wildcards or trailing slash. Use a browser with the Navigation API and a Node version with URL.canParse.

In Python pass `record_route` to DraftSession and `record_id` to run. In Node use `recordRoute` with discover, memory, scope and an explicit approver. Pass `recordId` to run and reattach on each new document. Owner callbacks receive the ID in mapping.recordId. Keep accounts and policies separate. The host must verify that the loaded document actually belongs to the job. An exact address alone cannot establish that.

A mismatched address stops the request before reading rows, capturing an image or asking the agent. Same-document history changes invalidate the local proposal even when the original address is restored. Review any uncertain action before continuing. An observer cannot prevent or undo an existing agent's own click.

The three commands exercise the same eight offline documents with a scripted agent. Direct and exact-URL modes each require eight agent actions. Grouping evidence by record route requires five agent actions and three local activations. All three perform eight selections. No live model was called or timed.

MITNC-1.0
