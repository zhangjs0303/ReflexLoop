# 让同一个看图接口选页和选行 / One image callback for links and rows

[English](#english) · [跨页 DeepSeek / Shared teacher](DRAFT-TEACHER.md) · [离线示例](../../pointer_agent.py) · [自动识别入口与摘要](DISCOVER-PAGES.md) · [测试](../../test/test_pointer_agent.py)

在受信网页上，代理可以对一小张截图给出一个鼠标落点。ReflexLoop 先找出落点对应的入口或选项，经过宿主核准再激活。它分别学习去哪些页面、到了以后选哪一行。页面上的选项会变，每张单都要重新读。

## 离线跑一遍

按 [Python 接入说明](../drafts/PYTHON-DRAFT.md) 准备 Node、Python Playwright 和 Chromium。在仓库根目录运行，可加 `--trace` 导出操作记录。

```sh
python3 tools/cue-choice/pointer_agent.py --direct
python3 tools/cue-choice/pointer_agent.py
```

脚本从 DOM 几何信息生成测试落点，按给定顺序做选择。它知道正确答案。这个检查可以验证接口、复用逻辑和点击结果，不能衡量模型看图能力或推理速度。

| 六张工单 | 每张请求导航落点 | 每张请求选行落点 | 点击事件合计 |
| --- | --- | --- | --- |
| 每次询问 | 3、3、3、3、3、3 | 3、3、3、3、3、3 | 42 |
| 会话内复用 | 3、3、3、0、0、0 | 3、3、3、3、0、0 | 42 |

每张单有三次前往子页、三次勾选、一次返回。两组都按既定规则返回汇总页，这一步无需询问。第四张单沿用了前三张单核验过的顺序。选行规则还要经过这一单的独立核对。最后两单仍然读取新数据、检查权限、执行操作和核验摘要。换一批输入可能更晚接管，也可能一直不接管。

## 如何挂载自己的代理

沿用[自动发现示例](DISCOVER-PAGES.md)的独立授权、可信队列及异常处理，将构造部分换成下面的写法。取消 `plan` 和 `next_step`，只给一个只读回调。每个独立任务、账户和版本使用单独会话。

```python
from reflexloop_routine import DraftRoutine

def attach(agent, policy):
    async def propose(png, instruction):
        # This callback proposes a single action and never touches a mouse.
        return await agent.propose(png, instruction)

    async def authorize(done, target, record_id, proposal):
        return await policy.allow_draft_link(
            record_id, done, target, proposal["url"], proposal["label"]
        )

    return DraftRoutine(
        goal=policy.goal, steps=policy.allowed_steps,
        record_route=policy.trusted_record_template, discover_pages=True,
        navigate_from_image=True, allow_screenshots=True,
        decide_from_image=propose, scope=policy.workflow_version,
        authority=policy.current_owner, permit_navigation=authorize,
        permit_step=policy.allow_step, approve=policy.allow_choice,
        verify_complete=policy.check_draft, reversible_draft=True,
    )
```

- PNG 的左上角是原点，每个 CSS 像素对应一像素。返回 `{"op":"click","x":35,"y":22}`，坐标须为整数。也可返回 `{"op":"select","text":"Route"}` 指定完整链接或行名。拿不准就返回 `{"op":"stop"}`。示例数字仅说明格式。
- 导航截图包含整条导航栏。提示含任务目标和已做完的步骤。选行截图包含当前表格。启用前确认两类画面和提示都允许交给此回调。此自定义回调自行管理网络调用、上传授权和计费限额。若回调接远程服务，需在宿主中另行限制。使用内置 Harness 时，改按[跨页接入](DRAFT-TEACHER.md)传入 `deepseek`，不要同时提供两个教师。
- 只允许静止、独占、可逆的 HTML 草稿。每页只允许一个完全可见的普通 `nav`，直接子项是全部预期文字链接，不能含账号区、图标、下拉菜单或额外操作。页面须在顶部，不支持缩放或动画。宿主仍须指定表题、任务语义、可信工单路径、网络访问范围和独立验收。
- 拒绝边缘、空隙、越界、歧义、跳回已选步骤或过早返回。教师参与导航时，批准后再截一次导航栏确认像素一致。复用时仍检查可见控件、结构、目标路径与宿主权限，省去教师看图。不能据此识别所有语义变化。
- 只有 `done` 才能继续下一单。出现 `handoff` 或 `inspect` 应交还控制并检查已完成动作，避免重放。会话退出清空记忆。

## English

Enable `discover_pages=True`, `navigate_from_image=True` and `allow_screenshots=True` explicitly. Replace the order planner with one read-only `decide_from_image(png, instruction)` callback. It receives the navigation strip or current table and proposes one crop-relative integer click, exact label or stop. Never dispatch input inside this callback. The adapter resolves the control, asks the independent owner policy and activates the approved element. It retains no mouse coordinates. The final review link is handled identically in both modes.

Use one fully visible, static, plain-text HTML nav containing only the expected links. Keep the page at its origin. Authorize both crops and prompts before use. The host controls network access, any model budget, record scope, step permissions and final checks. This path does not invoke the bundled DeepSeek harness. End the session on policy or task changes. Stop on any result other than done.

The offline Playwright fixture knows the order and computes test points from DOM boxes. Across six drafts it asks for 36 proposals in direct mode and 21 with reuse. The tests compare 30 document requests and 42 actions in each mode, including the selected rows. These are interface checks. Vision accuracy, real model calls and speed remain unmeasured.

MITNC-1.0
