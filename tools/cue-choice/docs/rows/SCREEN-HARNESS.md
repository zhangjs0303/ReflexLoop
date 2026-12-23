# Python 双屏视觉教师 / DeepSeek Harness for two views

[English](#english) · [同屏核对 / Matched traces](MATCHED-ROWS.md) · [双屏接口](PYTHON-SCREEN-ROWS.md) · [外发控制](../../reflexloop_switch.py) · [离线协议测试](../../test/test_screen_teacher.py)

一张图是只读表格，另一张是可撤销的预览开关。新任务需要选行时，模型看表格图和指令，回答第一列的完整名称。需要判断开关时，另一个独立会话看面板图和一个名称，回答当前开关状态。模型没有鼠标权限。Python 宿主独立核准整张控件清单、点击位置、实际输入和效果。

| 请求 | 交给 Harness 的内容 | 可接受的回答 |
| --- | --- | --- |
| sheet | 当前来源图、宿主指令 | 第一列中唯一的完整名称，或停止 |
| switch | 当前面板图、目标名称 | 该名称当前的布尔状态，或停止 |

开关前后两次读取采用相同的提示词。期望值、动作、前一张图、先前答案和本地规则都不随开关请求提供。选行与开关状态分别决定能否复用。练熟后两者都能本地处理的请求可以完全跳过模型。界面本身和指令中可见的内容仍可能透露信息。

## 先在本地检查

```sh
python3 tools/cue-choice/reflexloop_draft.py --check-deepseek
python3 -IB -m unittest discover -s tools/cue-choice/test -p test_screen_teacher.py -v
```

第一条只读取 macOS 上已安装 CLI 的版本与解析后的配置。第二条在进程边界用固定回包替代 CLI 推理，验证授权、隔离、预算与取消。完整的浏览器用例需要 Apple Vision 和 Python Playwright。普通 row_practice.py 命令仍然离线。这些检查都不衡量真实模型正确率或服务延迟。

## 接入已有宿主

下面的代码会在授权后使用本机账号，可能外发截图和文字并产生费用。仅用于允许外发、独占且可撤销的预览任务。复用[双屏示例](PYTHON-SCREEN-ROWS.md)的接口，先按 [Python 路径设置](PYTHON-ROWS.md)准备环境。不要把密码、会话或 API 密钥写入代码。

```python
from reflexloop_switch import DeepSeekScreens, ScreenSource, SwitchSession

async def process(owner, policy, max_calls):
    teacher = DeepSeekScreens(
        max_calls=max_calls, allow_upload=True,
        authorize_upload=policy.allow_image,
    )
    source = ScreenSource(
        snapshot=owner.intent, capture=owner.capture_table_png,
        columns=owner.visible_columns, approve=owner.approve_preview,
        mac_ocr="en-US", reuse_cells=True, parallel_views=True,
    )
    async with SwitchSession(
        authority=owner.authority, visit=owner.visit,
        capture=owner.capture_panel, act=owner.act, permit=owner.permit,
        exclusive_reversible=True, pixel_labels=True, mac_ocr="en-US",
        learn_from_peers=True, row_source=source, deepseek=teacher,
    ) as session:
        async for _ in owner.ready_tasks():
            result = await session.run_rows(
                reuse_choice=True, allow_local=True,
                timeout_ms=240000, dispatch_within_ms=155000,
            )
            if result["closed"] or result["status"] not in ("changed", "already"):
                return result
    return {"status": "done", "grants": teacher.grants}
```

- 只允许 run_rows 和 run_rows_on_arrival。省略 choose 和 read_state，混用两套教师会被拒绝。宿主仍须授权本地截图、核对真实输入与独占条件。上面时间以毫秒为单位，实际系统请按动作时效设置。
- 异步 policy.allow_image(role, png, goal) 收到当前准备发送的完整 PNG 和文字。role 为 sheet 或 switch。策略只能在本地判断是否允许外发，必须明确返回 True。CLI 配置检查通过并获准后，桥接层重新检查当前画面和授权，随后才允许写入临时图并启动推理。即使以后拒绝点击，已发出的图也无法撤回。
- 上限按发放外发许可计数，得到停止、异常或取消不会退款。一个任务可能消耗一次选行和两次状态读取。第一次读状态前至少需剩两次额度。每次外发仍单独审批。对同一个教师对象保持单个事件循环、串行调用。不要通过重建对象重置整批预算。
- 记录 uploads、remaining、harness 和 dispatched。授权次数不等于成功推理次数。harness 的 select、observed、stop 表示已解析回复，空数组表示没有请求教师。若进程中断该字段可能缺失。禁止把缺失当成零调用。输入前出错交还控制。已尝试输入却无法确认时先独立复核，不自动重试。

## English

This opt-in integration is limited to authorized, exclusive, reversible previews. A sheet request sends the visible source table and instruction. It accepts one exact first-column label or a stop. Each independent switch session sees the current destination image and the label only. It can report the current Boolean state or stop. Before and after prompts are identical. The requested state, action, prior observations, OCR rows and local rule are not supplied to the state reader. The host retains all input authority.

The first command checks the installed macOS CLI profile only. The second replaces the provider at the subprocess boundary. It tests the production bridge with synthetic responses, not model accuracy or speed. The ordinary command-line walkthrough stays offline.

Use the Python example only after approving capture and possible external processing. It can send complete screenshots and text through the configured account and incur charges. Omit choose and read_state. Only run_rows and run_rows_on_arrival may use this teacher. The host supplies the same callbacks as the [two-view guide](PYTHON-SCREEN-ROWS.md).

The local async policy.allow_image(role, png, goal) must explicitly return True for the exact outgoing PNG and text. After CLI preflight and approval the owner checks the live view again before the image can be written and inference launched. A later input veto cannot undo disclosure. Use one teacher per batch and serialize requests on one event loop. The shared grant limit counts refusals, cancellations and failures after authorization. Two grants must remain before starting a state pair. Each image still needs separate consent.

Inspect uploads, remaining, harness and dispatched independently. Grants do not measure completed calls. An empty harness list indicates no teacher request. A missing trace on interruption is unknown. Stop on handoff or inspect and independently verify uncertain effects before doing anything else.
