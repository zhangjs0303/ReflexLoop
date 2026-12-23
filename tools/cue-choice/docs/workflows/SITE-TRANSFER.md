# 换个网站，沿用同一套选择规则 / Transfer a routine to a new site

[English](#english) · [运行示例](../../transfer_agent.py) · [接口](../../reflexloop_routine.py) · [迁移测试](../../test/test_site_transfer.py) · [教师接入](DRAFT-TEACHER.md)

在 A 报价系统里，代理按顺序看路线、承运商和包装。换到 B 和 C，链接和复选框都搬了家，业务规则相同。系统能否重新定位当前页面，继续选对选项？

## 离线试玩

按 [Python 环境说明](../drafts/PYTHON-DRAFT.md) 准备 Node、Python Playwright 和 Chromium。在仓库根目录运行以下命令。浏览器无头运行，所有页面均在本机拦截生成。

```sh
python3 tools/cue-choice/transfer_agent.py
python3 tools/cue-choice/transfer_agent.py --trace
```

| 合成站点 | 脚本教师参与 | 发生的动作 |
| --- | --- | --- |
| A 第 1 至 3 单 | 每单选页 3 次，选行 3 次 | 每单 7 次 |
| A 第 4 单 | 选行 3 次 | 7 次 |
| B 第一单 | 0 次 | 7 次 |
| C 第一单 | 0 次 | 7 次 |

每单三次打开子页、三次勾选、一回汇总。最后一步始终有明确的返回链接。A 的选行由 Playwright 脚本操作，B、C 用当前 DOM 激活控件。例如 B 的路线表里有一行得 30 分，资格栏为 false，系统选了符合条件的 28 分。这个例子验证了接入和复用逻辑，未测真实模型速度。

如果两个站点能打开同一张工单，可以选择[对照两份可见表格识别改名字段](COLUMN-ALIGNMENT.md)。如果旧站已关闭，且宿主能确认新站只改变了同类型字段的排列和名字，可以选择[检查所有解释下的动作是否相同](ACTION-AGREEMENT.md)。下文描述默认的列名严格匹配模式。

## 哪些东西可以迁移

- **复用选择逻辑。** 顺序和每张表的规则要先在 A 分别完成核验。目标站只能读这些规则，不能请教师补答案、调用外部代理输入或增加训练样本。每次本地使用仍会增加复核计数，换站无法绕开原有复核期限。
- **重新识别实际页面。** 目标模板由宿主明确指定。域名、路径、导航顺序、行列位置、行名、数据、返回链接文字和摘要字段可以变化。每次按目标页实际 URL 检查身份，用目标页当前行重新计算选择。每个目标站的入口和摘要绑定单独保存，整单成功后才在本会话沿用。
- **保持相同的语义。** 工作流、表题、指令、控件性质、列名、数据类型和业务含义必须相同。Score 改为 Cost 时停在当前表。列名未变但含义已变的情况仍需宿主识别。不要让网页自行决定哪些站点等价。

## 接入自己的队列

以下示例只使用一个代理会话。宿主负责打开经过核准的工单汇总页。每个 job 的 template 来自宿主的可信任务清单，不能从不受信的页面读取。默认不启用跨站复用。

```python
from reflexloop_routine import DraftRoutine

async def process(queue, agent, policy):
    async def authorize(source, target, record_id):
        return await policy.same_workflow(source, target, record_id)

    async def navigation(done, title, record_id, proposal):
        return await policy.allow_link(record_id, done, title,
                                       proposal["url"], proposal["label"])

    async with DraftRoutine(
        goal=policy.goal, steps=policy.steps,
        record_route=policy.source, scope=policy.version,
        authority=policy.owner, discover_pages=True,
        reversible_draft=True, permit_transfer=authorize,
        permit_navigation=navigation, permit_step=policy.allow_step,
        next_step=agent.next_page, decide=agent.choose_row,
        approve=policy.approve, verify_complete=policy.verify,
    ) as runner:
        async for job, page in queue:
            if await policy.allow_surface(job, page) is not True:
                return {"status": "handoff"}
            target = None if job.template == policy.source else job.template
            result = await runner.run(page, record_id=job.id, reuse=True,
                                      transfer_route=target)
            await policy.record(job.id, result)
            if result["status"] != "done":
                return result
    return {"status": "done"}
```

使用 DeepSeek 时，按[共享教师](DRAFT-TEACHER.md)接入 `deepseek`、`allow_screenshots=True` 和 `navigate_from_image=True`，去掉 `next_step` 和 `decide`。源站可能产生模型费用，目标站默认不向教师发图。只有另外启用[单字段询问](FIELD-ADVICE.md)并核准上传时，才可能发送候选表头图。宿主自己编写的权限和验收回调也应在本地运行。

1. 只用于可信、独占、没有外部副作用、能撤销的原生 HTML 草稿。模板使用 HTTPS 和一个独立的 `{id}` 路径段。沿用[自动发现模式](DISCOVER-PAGES.md)的链接和摘要要求。即便 URL 不同，账户归属、操作权限和任务语义也必须由宿主重新确认。
2. `permit_transfer` 在进入目标工单前收到源站模板、目标站模板和工单号。必须显式返回 True。每个跳转还要通过 `permit_navigation`，每行选择还要经过 `approve`。此时 mapping 的 `transferURL` 是目标子页的完整地址。宿主独立限制网络请求，确认目标地址、权限、选择结果和整单结果。
3. `transfer.ready` 表示顺序和各行规则均可用于下一次迁移。它不能保证下一张表有唯一答案。若尚未就绪或已到复核期限，返回 `transfer-not-ready`。在 A 继续核验。参数 `transfer_route` 只用于目标站，需同时设置 `reuse=True`。
4. 目标数据并列、字段变化、权限拒绝或摘要失配都会停止。出现 inspect 时可能已进入子页或勾选过部分内容，先检查现场。程序不补点。默认退出会话会清空迁移能力。可选用[跨进程记忆](ROUTINE-RESTART.md)。这个接口不提供任意站点间的自动授权。

## English

Run the two commands above with Node, Python Playwright and Chromium installed. The fixture is offline. A scripted teacher takes four tickets on A to establish the route and the table policies. Two other synthetic origins change link paths, row order, columns, receipt identifiers and return labels. Each completes seven actions using the current DOM, with no teacher callback. Live speed and vision accuracy remain unmeasured.

Keep a single DraftRoutine session or explicitly enable [cross-process memory](ROUTINE-RESTART.md). Opt in with discover_pages=True and permit_transfer, and provide transfer_route only for an independently approved target with reuse=True. The source template remains the memory key. The target URL binds every actual page check and appears in mapping.transferURL for row approval. The host must separately authorize the workflow, exact links, rows, network and final outcome. By default, keep the same task meaning, instructions, captions, field names and types. [Paired views](COLUMN-ALIGNMENT.md) optionally allow renamed fields under independent authorization. Use only trusted, exclusive and reversible drafts.

A target cannot train the decision rule or ask the source teacher to choose a row. The optional [field advisor](FIELD-ADVICE.md) can request one header under a separate grant. Successful visits retain separate link and receipt bindings, and count toward the same audit interval. If transfer.ready is false, return to the source for verification. On handoff or inspect, stop and check what already happened. A tie or renamed column may be discovered after entering a target page.

MITNC-1.0
