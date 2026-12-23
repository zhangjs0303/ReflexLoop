# 翻到下一页，上一页的选择还在吗？ / Learn a routine across documents

[English](#english) · [自动发现 / Discover pages](DISCOVER-PAGES.md) · [完整演示](../../journey_agent.py) · [接入接口](../../reflexloop_routine.py) · [测试](../../test/test_draft_journey.py) · [同页操作](DRAFT-ROUTINE.md) · [工单绑定](../drafts/DRAFT-RECORDS.md)

一张工单从汇总页出发，分别打开路线、承运商和包装三个页面，选好后回到汇总页。每一页是新文档。代理开始时逐步决定接下来去哪。系统保留已核验的处理顺序，各张表分别学习选行条件。每次换页后，先用新页面上的可见摘要核对之前的选择，再决定能否继续。

## 本地运行

按 [Python 安装说明](../drafts/PYTHON-DRAFT.md) 准备 Node、Python 3.10+、Playwright 和 Chromium。在仓库根目录运行，加 `--trace` 导出逐单事件、页面请求和选择来源。

```sh
python3 tools/cue-choice/journey_agent.py --direct
python3 tools/cue-choice/journey_agent.py
python3 tools/cue-choice/journey_agent.py --fault lost
```

两条正常路径各处理六张工单。每张工单加载五次文档，实际激活四个链接和三个复选框。两条路径都会按次核对链接、工单号和已选内容。

| 处理过程 | 询问下一页的次数 | 原代理执行的选行次数 | 本地选行次数 |
| --- | ---: | ---: | ---: |
| 每步询问 | 18 | 18 | 0 |
| 允许复用 | 9 | 12 | 6 |

前 3 单由原代理决定顺序并选行。第 4 单沿用顺序，仍由原代理选行。第 5、6 单的两项决策均可本地完成。程序始终要翻页和选择，少的是对原代理的请求。链接激活在两组都由同一套本地代码完成。原代理选行使用 Playwright 鼠标，本地选行使用 DOM 激活。示例使用离线拦截的测试站和脚本代理，未计时比较，未调用在线模型。

## 故障如何处理

把第三条命令的 `lost` 换成下表的其他选项，故障都出现在第六单。列出的数字仅统计这一单。

| 参数 | 故障 | 已激活链接 | 已选行 | 何时停止 |
| --- | --- | ---: | ---: | --- |
| wrong-link | 承运商链接属于另一张单 | 1 | 1 | 点击错误链接前 |
| duplicate | 两个相同承运商入口 | 1 | 1 | 选择入口前 |
| lost | 到达承运商页时路线摘要消失 | 2 | 1 | 选择承运商前 |
| redirect | 合法入口返回意外重定向 | 2 | 1 | 浏览器已请求重定向地址，停止后续选择 |
| wrong-summary | 返回汇总页发现承运商摘要错误 | 4 | 3 | 整单验收前 |

`completed` 记录当时在原页操作并核验过的步骤。`witnessed` 记录最近一次在后续页面完整核对过的前缀。它们都无法证明服务端已保存。出现 `inspect` 后会话失效。先核对实际草稿，禁止重放或自动补点。若取消任务，外部代理也必须停止并核对动作。

## 接入正在运行的 Python 代理

适用于自己控制的独占、可撤销、同源 HTTPS 草稿。仅开启预览用的复选框。页面跳转需要真实加载新文档。只有在以下约定都成立时才使用。

- `record_route` 指定汇总页模板。`record_id` 取自可信队列。每个步骤的页面地址是当前汇总页网址加斜杠和一个固定路径段。主机、工作区和操作类型不能随单变化。
- `pages` 指明允许的页面范围和可见摘要位置。键是表题，也是入口链接的完整显示文字。值由子路径和 CSS 选择器组成。每个选择器只匹配一处独立摘要文字，逐字等于该步选中的行名。尚未做过的步骤没有摘要元素。新页面的当前复选表须为空，所有执行相关元素均须可见且没有浮层。
- `review_link` 是回汇总页的可见链接文字。链接须唯一且没有新窗口、下载或内联点击行为。只在已知链接无外部副作用的应用启用。浏览器可能在落地校验前发起重定向请求，宿主须独立限制网络和页面权限。
- 宿主负责确认账号、任务以及业务结果。保持会话内各表的意义稳定。每次改变权限、教师或任务语义都重开会话。当前版本的顺序和选择规则保存在进程内。

```python
from reflexloop_routine import DraftRoutine

async def handle_queue(queue, agent, policy):
    async with DraftRoutine(
        goal="Preview a delivery quote",
        steps={
            "Carrier": ("Choose the highest eligible carrier score", True),
            "Packaging": ("Choose the lowest eligible packaging score", True),
            "Route": ("Choose the highest eligible route score", True),
        },
        pages={"Carrier": ("ship", "#ship"), "Packaging": ("pack", "#pack"),
               "Route": ("path", "#path")},
        record_route="https://console.test/team/blue/tickets/{id}",
        review_link="Review quote",
        next_step=agent.next_table,
        decide=agent.choose_label,
        scope=policy.workflow_version,
        authority=policy.current_owner,
        permit_navigation=policy.can_navigate,
        permit_step=policy.allow_step,
        approve=policy.allow_choice,
        verify_complete=policy.check_quote,
        reversible_draft=True,
    ) as runner:
        async for job, page in queue:
            if await policy.allow_surface(job, page) is not True:
                return {"status": "handoff"}
            result = await runner.run(page, record_id=job.id, reuse=True, within_ms=90000)
            if result["status"] != "done":
                return result
    return {"status": "done"}
```

`permit_navigation(done, destination, record_id)` 逐次授权链接激活。返回汇总页时 destination 为 None。进入新页后，`permit_step(prefix, index, record_id)` 再核对本次选行权限。`verify_complete(order, record_id)` 在最终汇总页独立验收。三个异步回调均只读，只有布尔值 True 放行。其余参数见[同页接口](DRAFT-ROUTINE.md)。使用[旁观模式](OBSERVE-AGENT.md)时必须预先授权并限制原代理，它已经发出的输入无法由观察者阻止。

## English

The host provides an unordered set of two to eight permitted draft tables, each with a fixed child path and a CSS selector for a visible receipt. The trusted job ID binds all pages to the same record. Start on the record overview. After three verified examples the routine may reuse the page order. Each table must independently qualify for local selection. On arrival, every completed step must have exactly one matching receipt with the previously selected row label. Future receipts must be absent. The new checkbox table must start empty. After the last selection the routine returns to the overview and asks the owner to verify the entire draft.

Use only exclusive, trusted, reversible HTTPS drafts with ordinary same-origin links and full document loads. The owner approves each navigation, including the return with destination None, and separately authorizes each step on its destination. The browser can issue a redirect request before the landing check. Enforce network restrictions separately. Neither a checked box nor its later visible receipt proves durable storage. Inspect uncertain effects before doing anything else. Never blindly retry.

Run the three commands above with Node, Python Playwright and Chromium. The first two make 24 link activations and 18 checkbox selections each. Requests for the next page fall from 18 to 9. Agent-performed selections fall from 18 to 12. The observed scripted teacher uses the Playwright mouse, while local choices use DOM activation. The fixture is offline. No real model cost or speedup was measured. The last command drops a receipt on the final record. Check the difference between completed and witnessed in the trace.

MITNC-1.0
