# 该选谁，怎样操作 / Choosing a row and operating its switch

[English](#english) · [重启后复用 / Restart](CHOICE-RESTART.md) · [完整示例](../../row_practice.py) · [开关接口](../switches/PYTHON-SWITCH.md) · [规则如何筛选](ROWS.md)

[来源表只有截图时 / Use a Canvas screenshot](PYTHON-SCREEN-ROWS.md)

任务是为最早到期的服务开启预览。今天排在第一行的是 API，下一次可能是 VPN。换到通知面板，所有标签和位置都变了。一条经验负责从当前表格中选择名称，另一条经验负责根据当前画面决定要不要点、在哪里点。两条经验独立审核。

## 亲自跑十步

在仓库根目录使用 Python 3.10+、Node 20+ 和 Python Playwright。建议使用独立的虚拟环境。安装后示例只打开离线无头 Chromium，使用页面内的鼠标，不接管系统输入。

```sh
python3 -m pip install playwright==1.60.0
python3 -m playwright install chromium
python3 tools/cue-choice/row_practice.py
```

在装有 Swift 命令行工具的 macOS 上，可以再用本地 Apple Vision 从截图识别标签。两种方式均可追加 `--trace` 查看逐步 JSON。

```sh
python3 tools/cue-choice/row_practice.py --pixels
```

两种模式都使用结构化日期表、脚本选行教师和读取复选状态的测试教师。普通模式从网页取得标签的文字及文字框。截图模式只把标签识别改为 Apple Vision。宿主独立核对全部可用开关、授权目标和实际效果。评分器在动作完成后核对目标、浏览器可信点击事件与其他选项。此处没有运行在线模型。

| 步骤 | 观察 |
| --- | --- |
| 1–2 | API 恰好都是第一行。按名称、行号和最早日期选择都能解释。第 2 次无需再点。 |
| 3–5 | 最早日期移到第 4 行，排除固定位置和固定名称。随后两次预测由独立选择核对。第 5 步仍需教师选行，已能本地判断开关。 |
| 6–7 | 换到 B、C。新标签和新位置由当前画面提供。两项判断都能本地做。 |
| 8 | 指令改成最晚。重新请教师选行，开关仍可在本机操作。 |
| 9–10 | 回到最早，日期又变了。复用之前保留的规则，重新选出 Mint 和 Chat。 |

`choice.source` 说明谁选名称，`route` 说明谁判断开关。`choice.stage` 是这次结束后的学习状态。进入 ready 的当次仍可能是教师作答。核对 `choice.localSinceAudit` 可看出切换任务后是否保留了检查进度。

## 接入 Python 代理

沿用 [SwitchSession 的完整宿主要求](../switches/MUSCLE.md#python)。以下是已获授权、独占、同向、可逆的小方框开关面板。使用一个会话处理同一来源的多种指令。账号、权限或数据来源变化时关闭旧会话。

```python
from reflexloop_switch import RowSource, SwitchSession

source = RowSource(snapshot=owner.current_task, choose=agent.choose_label,
                   approve=owner.approve_preview)

async with SwitchSession(
    row_source=source, authority=owner.authority, visit=owner.visit,
    capture=owner.capture, recognize=owner.recognize, read_state=agent.read_state,
    permit=owner.permit, act=owner.act, exclusive_reversible=True,
    learn_from_peers=True, edge_tolerance=True,
) as session:
    async for event in owner.ready_tasks():
        result = await session.run_rows(reuse_choice=True, allow_local=True)
        if result["closed"] or result["status"] not in ("changed", "already"):
            break
```

`snapshot()` 是同步、本地、低开销的当前任务读取。必须返回新鲜且完整的同结构数据。以下是两行示意，标签必须覆盖整个目的面板。

```python
{
    "instruction": "Enable the earliest preview",
    "on": True,
    "revision": 42,
    "rows": [
        {"text": "API", "values": {"date": "2026-01-09"}},
        {"text": "DNS", "values": {"date": "2026-01-04"}},
    ],
}
```

- 每次提交用严格递增的安全整数版本。内容或语义变化时立即提升版本。宿主会反复核对完整内容，包含行序、布尔值和数字类型。两次采样之间的瞬时变化需要版本号兜底。
- `await choose(task)` 只返回当前表内的完整名称或 None。`await approve(task, goal)` 收到独立副本和含 text、on 的提议。每条路径都必须得到严格的 True。批准只能说明此动作被允许，业务语义仍由宿主负责验证。
- `reuse_choice` 和 `allow_local` 分别启用规则选择与开关复用，默认均关闭。宿主仍要核对完整控件清单并在输入前同步执行 commit。交回控制权后先检查。inspect 或未完成的 I/O 需要独立检查真实效果，禁止自动重发。
- 每表 2–16 行，每行 1–8 个同类型列。允许布尔值、安全整数和有效 ISO 日期。每个精确指令、开关方向及列名与类型组合独立学习。支持唯一布尔匹配，或按至多一个布尔条件过滤后取唯一最大或最小。没有唯一答案会回到教师。
- 每次会话最多保留八种任务。第九种仍可询问教师，`choice.retained` 为 false。不会为了新任务挤掉待复核或被否决的记录。每连续五次本地选择后要再问一次教师。切换指令不会刷新计数。关闭会话清除选行记录，独立的开关记忆不保存这些规则。

## English

Run the first block from the repository root with Python 3.10+ and Node 20+. Use the second block on macOS with Swift tools for Apple Vision labels. Both examples use the same offline headless Chromium fixture, structured dates, a scripted selector and a native checkbox test reader. The fixture checks the browser's trusted click events and every final state after execution. No system pointer or live model is used.

Follow `choice.source` for target selection and `route` for switch interpretation. A rule becomes eligible after competing names and positions have been eliminated and two fresh, diverse predictions have been independently checked. Step 5 still asks for a target while the switch is local. Steps 6 and 7 transfer to new panels. Step 8 requests the latest date. Steps 9 and 10 return to earliest with new inputs and retain the earlier audit count.

Use one RowSource per authorized owner and data source. Supply a cheap synchronous complete snapshot in the format above. Advance revision on every submission and every semantic change. A task has 2–16 unique labels matching the full panel, each with the same 1–8 Boolean, safe integer or ISO calendar date fields. Awaitable choose returns an exact label or None. Awaitable approve must independently return True for the proposed text and state on either route. An authorization alone does not establish business correctness. Keep the panel exclusive and reversible. Independently inspect uncertain effects before proceeding.

Both reuse flags default to false. The first eight distinct combinations of instruction, direction and typed schema retain separate in-memory evidence. Further tasks call the teacher without displacing entries. Ties require the teacher. The sixth consecutive local choice requires an audit. Changing instructions preserves audit counts and vetoes. Closing the session clears all row rules. JavaScript callers can opt into `createRowLibrary` in [row-habit.cjs](../../row-habit.cjs) for structured tasks with the same callbacks as [createRowHabit](ROWS.md). The original single-task API is unchanged.

License · MITNC-1.0
