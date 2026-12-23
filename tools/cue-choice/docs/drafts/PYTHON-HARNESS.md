# Python 直接接入 DeepSeek Harness / Connect the macOS image teacher

[English](#english) · [跨页 DeepSeek / Shared teacher](../workflows/DRAFT-TEACHER.md) · [双屏视觉教师 / Screen teacher](../rows/SCREEN-HARNESS.md) · [Python 页面接入](PYTHON-DRAFT.md) · [离线测试](../../test/test_deepseek_target.py) · [Node 适配器](../../../../vision/harness.cjs)

Python 持有浏览器、任务和操作权限。陌生的选择可交给本机安装的 DeepSeek Harness 看图。练熟后，ReflexLoop 用当前页面的可见 DOM 数据重新选行，本地核验并执行。只能用于可信、无外部副作用、可以撤回的草稿复选框。模型只提议一个完整行名，也可以放弃。

## 只检查本机配置

在仓库根目录执行下面这条命令。它查询 CLI 版本和解析后的配置。不打开浏览器，不读屏，不发起推理，不验证账号余额或模型是否能答对。

```sh
python3 tools/cue-choice/reflexloop_draft.py --check-deepseek
```

Python 环境中也可以使用 `await check_deepseek()`。需要 Node 和已安装的 macOS DeepSeek Harness。模型连接由本机 Harness 账号管理。不要在代码里写入账号密码或 API 密钥。

## 接入真实决策前

以下示例会在宿主明示许可后把图片和目标文字交给已配置的账户，可能产生费用。先按 [Playwright 接入说明](PYTHON-DRAFT.md) 设置模块路径。宿主需要独立判断整张视口能否用于本地截图、裁剪图和目标是否允许外发，以及这个选择能否在当前页面执行。

```python
from reflexloop_draft import DeepSeekTarget, DraftSession

async def process_previews(requests, policy, max_calls):
    teacher = DeepSeekTarget(
        max_calls=max_calls,
        allow_upload=True,
        authorize_upload=policy.allow_crop_and_goal,
    )
    async with DraftSession(
        scope=policy.workflow_version,
        authority=policy.current_owner,
        reversible_draft=True,
        allow_screenshots=True,
        deepseek=teacher,
        approve=policy.allow_choice,
    ) as session:
        async for page, caption, instruction in requests:
            if await policy.allow_local_capture(page, caption, instruction) is not True:
                return {"status": "handoff"}
            result = await session.run(
                page, caption=caption, instruction=instruction,
                on=True, reuse_choice=True, dispatch_within_ms=90000,
            )
            if result["status"] not in ("already", "changed"):
                return result
    return {"status": "done", "grants": teacher.grants}
```

- `policy.current_owner()` 同步返回稳定的非敏感账号标识。权限或账号变化时必须失效。其他三个策略函数都是异步函数，只允许返回布尔值。策略函数应在本机执行，不修改页面。
- `allow_local_capture(page, caption, instruction)` 同时确认当前页面属于允许操作的可撤销草稿。截图时整个视口 PNG 先在本地从 Python 传到 Node。请避免同屏显示无关信息。
- `allow_crop_and_goal(png, goal)` 收到候选外发 PNG 字节和任务文字。CLI 只读配置检查通过后，才会调用它。只有明确返回 `True`，才允许把该图写入临时目录并启动看图请求。标题、列名、表内所有行以及重叠绘制的内容都有可能进入请求。裁剪无法保证保密。
- `allow_choice(task, goal, mapping)` 负责每次操作前的独立检查，任务含结构化行，目标含行名和勾选方向。教师和本地选择都要过这一关。此时模型可能已收到图片，拒绝点击不会撤回外发。
- 每次模型决策只请求一个完整行名或停止。坐标回答、重复字段和额外动作都会遭到拒绝。收到有效行名后本机复拍确认画面未变，核对控件和勾选结果。页面输入使用 DOM 激活。需要物理鼠标或没有标准 HTML 表格的程序不适用。

## 怎样看记录

| 字段 | 含义 |
| --- | --- |
| `choice.source` | 本次选行路径。仅凭 agent 不能确定实际发起了推理 |
| `visual.captures` | 本机页面截图次数。教师给出有效答案通常要截两次，本地选择为零 |
| `upload.authorized` | Python 本次是否发放外发许可 |
| `upload.remaining` | 该教师对象上剩余的许可数 |
| `harness.outcome` | unused、budget、denied、failed、select 或 stop 等教师阶段信息。中断时可能没有此字段 |
| `status` | 最终操作状态，独立于教师答复。只有 changed 或 already 代表浏览器状态核验成功 |

上限针对同一事件循环内共享的 `DeepSeekTarget` 对象。许可一经发出便扣除，即使后续失败、取消或教师放弃。许可数与实际账单可能不同。额度用尽后已有本地规则仍可使用，需要教师时停止。跨进程运行时，每个新对象有自己的上限。整个批次的预算需由宿主在 `allow_crop_and_goal` 中另行管理。

更换教师或策略时另用存储目录。选择记忆与外发预算分开。取消、断线或 `inspect` 之后先核查实际页面，切勿自动补点。独立的工具进程会尽力取消正在等待的请求，已经送达的内容无法收回。

## 不用真实模型验证连接

安装了 Python Playwright 及其 Chromium 后，在仓库根目录执行。

```sh
python3 -IB tools/cue-choice/test/test_deepseek_target.py -v
node --test vision/test/harness.test.cjs
```

上述测试拦截 CLI 的配置检查和决策进程，使用预设回答。它们检查外发内容、次数上限、教师拒绝、错误回复、取消和操作权限，无法证明真实模型的正确率或速度。

## English

Run the local check above to verify the installed macOS Harness CLI version and resolved read-only profile. It sends no image or inference request. It cannot verify account access, credits, latency or accuracy. The Python example is the live path and can incur charges. Keep credentials in the installed Harness.

Use only trusted, reversible HTML preview checkboxes with no external effects. Authorize the page and its entire viewport before the request. Python passes the viewport to the local Node worker. After local profile validation the async upload policy sees the actual outgoing crop bytes and goal. Literal True grants one request. The image can include every visible row and overlapping content. An exact target label is checked against a fresh local capture. The async choice policy sees structured rows, the proposed label and checkbox state, and the mapping. It must approve every activation including local reuse. A choice veto does not undo an upload.

Share one teacher object per event loop to enforce a grant cap across sessions. A grant counts even if the request fails or is cancelled. A new object receives a new budget. Use a separate owner ledger across processes. Exhaustion permits already learned local decisions and stops new teacher calls. Check the final browser status independently. Inspect uncertain outcomes before continuing. The tests above replace both CLI entry points with offline fixtures and provide no live performance evidence.

MITNC-1.0
