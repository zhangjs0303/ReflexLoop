# DeepSeek Harness 跨页选项接入 / Shared teacher for links and rows

[English](#english) · [跨站迁移 / Site transfer](SITE-TRANSFER.md) · [本机预检](../../check_draft_teacher.py) · [跨页接口](../../reflexloop_routine.py) · [离线回归](../../test/test_menu_teacher.py)

在同一个草稿里，选下一页和选表格行可以共用一个 `DeepSeekTarget`。陌生步骤向模型请求可见选项的完整文字。练熟后，ReflexLoop 在当前页面重新定位控件、核准权限并复查结果。模型不能直接操作浏览器。适用范围是受信、独占、可撤销、无外部副作用的 HTML 草稿。

跨站模式还可选择[只询问一个字段的含义](FIELD-ADVICE.md)。启用后，选页、选行和字段问题共用同一 DeepSeekTarget 上限。下方默认预检只覆盖选页和选行。

## 先查接入，不发图

按 [Python 环境说明](../drafts/PYTHON-DRAFT.md) 配好 Node、Python Playwright 和 Chromium。本机需要安装 macOS DeepSeek Harness。在仓库根目录运行以下命令。

```sh
python3 tools/cue-choice/check_draft_teacher.py
```

预检查询本机 CLI 版本与隔离配置，然后用离线 Chromium 渲染两张合成草稿。第一张检查导航截图。第二张只按预设路径打开一个合成子页，检查表格截图。两次外发审批都固定拒绝。输出应包含 `link` 和 `row` 两次拒绝、`grants=0` 和 `changedRows=0`。这不能验证账号余额、识图能力或实际模型速度。

没有安装 Harness 也可以在 macOS 或 Linux 上跑离线测试。测试替换两个 CLI 入口，使用预设标签，包含并发额度、取消、授权中途变化、失败保留和实际浏览器事件核对。

```sh
python3 -IB -m unittest discover -s tools/cue-choice/test -p 'test_menu_teacher.py' -v
```

## 接入已有 Playwright 队列

下面的函数供宿主调用。接入后如果放行上传，将调用已配置的真实服务，可能产生费用。使用独立的测试账户和无敏感内容的授权页面。在同一事件循环、同一预算下，跨工单或跨会话持有同一个 teacher 对象。不要在每单开始时新建对象。

```python
from reflexloop_draft import DeepSeekTarget
from reflexloop_routine import DraftRoutine

def make_teacher(policy, cap):
    return DeepSeekTarget(
        max_calls=cap, allow_upload=True,
        authorize_upload=policy.allow_crop_and_goal,
    )

async def handle(queue, teacher, policy, reuse):
    async def authorize(done, target, record_id, proposal):
        return await policy.allow_draft_link(
            record_id, done, target, proposal["url"], proposal["label"]
        )

    async with DraftRoutine(
        goal=policy.goal, steps=policy.allowed_steps,
        record_route=policy.trusted_record_template, scope=policy.workflow_version,
        authority=policy.current_owner, reversible_draft=True,
        allow_screenshots=True, deepseek=teacher,
        discover_pages=True, navigate_from_image=True,
        permit_navigation=authorize, permit_step=policy.allow_step,
        approve=policy.allow_choice, verify_complete=policy.check_draft,
    ) as runner:
        async for job, page in queue:
            if await policy.allow_surface(job, page) is not True:
                return {"status": "handoff"}
            result = await runner.run(page, record_id=job.id, reuse=reuse,
                                      within_ms=420000)
            await policy.record_locally(job.id, result)
            if result["status"] != "done":
                return result
    return {"status": "done", "remaining": teacher.remaining}
```

1. 宿主提供真实的任务说明。若步骤有先后依赖，目标须说清这些依赖。模型只看到当前导航条、目标和已完成的步骤，无法从一条含糊指令知道评分器的私有顺序。选行只提供当前表格和选行指令。两个入口都只接受完整标签或停止。
2. 宿主负责工单来源、账户身份、可信 URL、独占输入、页面网络限制和最终业务验收。查看[页面结构约束](POINTER-AGENT.md)和[摘要字段核对](DISCOVER-PAGES.md)。`allow_surface` 应覆盖允许本机截图的全部页面和视口。会话中不要更换策略、用户或任务语义。
3. `allow_crop_and_goal(png, goal)` 拿到实际准备上传的 PNG 与目标。图片可能含标题、无关行或同时出现在局部区域的文字。只有字面布尔值 True 才允许继续。Harness 会统一 PNG 编码，适配器核对转换前后的 RGB 像素。授权等待结束再复拍，导航核对局部截图，表格核对本地视口和控件。外发后收到答案还要独立核对目标和页面。裁剪和复查不能消除所有泄露或并发风险。
4. `permit_navigation` 在每次打开链接前核准当前工单、前缀和真实 URL。最终回到汇总页时 target 为 None。固定返回不调用教师。所有行选择都要经过 `approve`。每一步的校验不能替代 `verify_complete` 的业务验收。拒绝、超时或取消后先检查实际页面，避免重复执行。
5. `reuse=False` 仍经过相同的检查，每个选择询问教师。`reuse=True` 允许已经验证的顺序或选行规则分别接管。做对照时，使用不同的冷启动 runner 和独立的网页状态。保持用户可见任务说明一致。把学习、回退和核验都计入整批用时。

## 如何读回执

| 字段 | 解释 |
| --- | --- |
| `teacher.events` | 按发生顺序记录 link / row、authorized、outcome。仅记录到达的决策点，最终固定返回不占一项。 |
| `teacher.grants` | 本单实际发出的外发许可数。即使服务失败、答错或放弃也消耗许可。 |
| `teacher.remaining` | 此刻共享对象的剩余额度。跨线程、进程和重启需要宿主自己的预算账本。 |
| `order_source`、`steps` | 判断是否沿用顺序，以及每一步实际走的选行路径。unused 只说明没有走该次教师请求。 |
| `status`、`completed`、`witnessed` | 整单结果、已完成选择、最近一次换页后核对过的选择。页面证据无法证明服务端持久保存。 |

额度耗尽仍允许纯本地步骤。再次需要模型时停下。许可数反映上限，不能替代服务商账单、实际推理次数或端到端时间。任务被取消时可能拿不到本单结果，已扣额度仍体现在 teacher.grants 中。

## English

One DeepSeekTarget can supply exact visible labels for both navigation links and table rows. The host retains control of the browser. Use only trusted reversible HTML drafts with the [required layout](POINTER-AGENT.md). Supply owner instructions that explain real ordering constraints. Never rely on an unspoken test order.

Run the first command to check the installed macOS CLI and two local synthetic crops. Both upload decisions always return False. The second command runs an offline replacement for both CLI entry points. Neither command evaluates a live model.

The integration example can incur charges. Provide a trusted Playwright queue, an independent host policy and one shared target per budget and event loop. Authorize the entire local capture surface, each exact outgoing crop and goal, each destination and choice, and the final business result. Explicitly constrain network access. Each granted request consumes budget even if it fails or is cancelled. The cap is local to the target object. Exhaustion permits eligible local decisions and stops new teacher requests.

Read teacher.events for the ordered link and row decisions and teacher.grants for grants on this ticket. A grant does not prove billable usage. The fixed review link still needs host permission. Check status and the actual page before resuming from a partial run. Live speed and accuracy require a separate evaluation.

MITNC-1.0
