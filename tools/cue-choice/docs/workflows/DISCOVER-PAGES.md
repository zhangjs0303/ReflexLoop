# 从已执行的操作识别跨页摘要 / Discover page and receipt bindings

[English](#english) · [分段选页 / Learn fragments](FRAGMENTS.md) · [跨站迁移 / Site transfer](SITE-TRANSFER.md) · [看图选页与选行 / Image callback](POINTER-AGENT.md) · [多页接口](DRAFT-JOURNEY.md) · [完整示例](../../journey_agent.py) · [自动识别测试](../../test/test_auto_pages.py)

首次接入一张报价草稿，可以省去逐项填写子路径、摘要 CSS 选择器和返回链接文字。宿主仍要指定可信的汇总页地址、允许的任务和权限。这个模式默认关闭，适用于受信、独占、可逆的原生 HTML 复选草稿。

## 试一次

按 [Python 环境说明](../drafts/PYTHON-DRAFT.md) 安装 Node、Python Playwright 和 Chromium。在仓库根目录运行。各命令从空会话开始，使用离线拦截的合成网页和脚本代理。可加 `--trace` 导出完整记录。

```sh
python3 tools/cue-choice/journey_agent.py --opaque
python3 tools/cue-choice/journey_agent.py --opaque --discover
python3 tools/cue-choice/journey_agent.py --opaque --discover --fault ambiguous
```

`--opaque` 让路径和摘要字段名相互独立，并在不同工单中调换摘要显示顺序。第一条命令给程序完整配置。第二条只提供任务集合和汇总页模板。两种模式在六张单上都发起 30 次文档请求，触发 24 次链接激活、18 次选行。逐项核对三者的顺序、选中行及执行方式。未测在线模型速度。

第三条命令在最后一单制造歧义。路线和承运商的摘要都写着同一个路线名称。系统应停在包装页，包装项没有勾选。也可用 `--fault moved` 改变已学过的入口路径，或用 `--fault renamed` 改变摘要字段标识。前者在汇总页停止，后者在下一页停止。

## 工作原理

1. 宿主提供表题集合。汇总页每个表题必须只对应一个可见普通链接，链接文字逐字一致，目标是同一张工单的直接子路径。子页必须有唯一链接回到同一个汇总页，返回文字在整个流程中保持一致。发现的目标须由宿主逐次核准。
2. 用户授权的代理在一张表上做出选择，系统记下当次实际勾选的行名。换页时，它将已选行名与新页面的可见摘要逐项匹配，得到每个步骤的摘要字段标识。无需依赖显示位置。绑定在同一张单内保持一致，整单通过后才跨单沿用。
3. 已学的路径、返回文字或字段标识改变时停止。选行和顺序仍按[独立的证据要求](DRAFT-ROUTINE.md)学习。每个新页面都重读并核对，绝不从旧工单复制目标行名。

摘要应为页面中独立的 `output` 或 `role="status"` 元素，每个有稳定的 name 或 id，优先使用非空 name。标识以英文字母开头，后续可含英文字母、数字、下划线或连字符，总长不超过 64 个字符。摘要不能嵌套在表格、表单、链接或按钮里。每个已选行名必须与一项可见摘要唯一相等，不允许多余摘要、重复值或隐藏副本。页面另有全局状态栏、不同表可能选择同名值、摘要带金额前缀等情况，优先保留原来的显式映射，或交还原代理。

## 接入示例

以下函数接收宿主已有的队列、代理和策略对象。它们需要绑定当前合法工单。与手填接口相比，移除 `pages` 和 `review_link`，打开 `discover_pages=True`。导航回调增加第四个参数，是本次链接的只读提议。

```python
from reflexloop_routine import DraftRoutine

async def preview(queue, agent, policy):
    async def authorize(done, target, record_id, proposal):
        return await policy.allow_draft_link(
            record_id, done, target, proposal["url"], proposal["label"]
        )

    async with DraftRoutine(
        goal=policy.goal, steps=policy.allowed_steps,
        record_route=policy.trusted_record_template, discover_pages=True,
        next_step=agent.next_table, decide=agent.choose_label,
        scope=policy.workflow_version, authority=policy.current_owner,
        permit_navigation=authorize, permit_step=policy.allow_step,
        approve=policy.allow_choice, verify_complete=policy.check_draft,
        reversible_draft=True,
    ) as runner:
        async for job, page in queue:
            if await policy.allow_surface(job, page) is not True:
                return {"status": "handoff"}
            result = await runner.run(page, record_id=job.id, reuse=True)
            if result["status"] != "done":
                return result
    return {"status": "done"}
```

即使在首次发现时也要根据独立权限核对完整网址和动作含义。不能只凭链接标题放行。宿主须负责拦截未经许可的网络请求。页面跳转后的核对无法撤回已发出的请求。外部代理的操作须预先授权，旁观者无法阻止其已发出的输入。

`discovery.destinations` 和 `discovery.receipts` 记录本单已识别的入口与摘要数量。`accepted` 只在整单核验通过时为真。`completed` 表示当时在原页做过的操作。`witnessed` 表示后续页面最近一次完整核对过的选择。二者均不能证明服务端持久保存。出现 inspect 或取消时，先检查实际页面和外部代理状态，禁止盲目补点。会话内学习，退出即清空。

## English

For trusted reversible drafts, set discover_pages=True and omit pages and review_link. Keep the record URL template, step captions, task instructions and owner checks. The navigation callback now receives a fourth argument containing the exact proposed url and label. Check both against an independent owner policy before authorizing any navigation. Enforce network restrictions separately. Landing checks cannot prevent a redirect request.

The overview must contain one plain same-record child link per caption. Each child page needs a unique return link. After a verified choice, the next document must expose one distinct matching output or role=status element per prior selection. Each must have a stable name or id. The adapter binds by exact selected value and checks the bound fields on subsequent pages and records. Extra outputs, duplicate values, missing receipts, changed destinations and changed identifiers stop the workflow. The host still verifies the complete draft. Avoid this mode if identical labels are valid across steps.

Run the commands above to compare manual configuration and discovery, then inspect a duplicate-value fault. The test fixture changes receipt order and uses identifiers unrelated to the paths. The same six records produce identical document requests and click events under both configurations. The planner and teacher are offline scripts. No live model was timed.

MITNC-1.0
