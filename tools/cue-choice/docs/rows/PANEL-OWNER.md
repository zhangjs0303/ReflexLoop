# Python 独占面板与返回检查 / Exclusive panel returns

[English](#english) · [实现](../../panel_owner.py) · [双屏示例](../../row_practice.py) · [返回条件](LOCKED-RETURNS.md)

你在 B 面板打开 Mail，去 C 操作，再回 B。这次要打开 Chat。系统可以复用上次确认的画面身份，仍然必须从新指令确定目标并验证点击结果。

## 先判断能否使用

适用于单一宿主管理的、可撤销的独立设置开关。所有外部写入都必须经过同一个 PanelOwner。宿主有能力排除其他输入、后台更新、动画、定时器和独立导航，而且知道渲染什么时候完成。独占必须一直保持到结果验收结束。

**这个类只能协调同一个 asyncio 事件循环内的参与者。** 它没有锁定浏览器、操作系统或远程服务的能力。普通网站、游戏、共享桌面和仍会自行变化的窗口请保留常规路径。只等待两帧或检查一次页面状态不足以证明独占。

## 运行

按[双屏示例](PYTHON-SCREEN-ROWS.md)准备环境。在 macOS 仓库根目录运行。两边使用相同的无头 Chromium、Apple Vision、脚本选择教师和开关状态读取器。没有在线模型请求或桌面输入。

```sh
python3 tools/cue-choice/row_practice.py --screen
python3 tools/cue-choice/row_practice.py --screen --locked-returns
```

第二条命令第 10 步应显示 locked-return。初次进入 A、B、C 各需至少四帧、跨越至少 300 毫秒。返回时要求当前完整图像与离开该面板时最后验收的图像一致，且有两次相隔不超过 250 毫秒的相同现场读取。其余截图、选行、当前控件清单、授权、截止时间和效果核验都保留。

加 `--trace` 输出 JSON。result.watch.samples 只统计面板身份检查，delivery.panelCaptures 是目标面板所有截图数，delivery.grants 是授权请求数。delivery.totalMs 从本项任务开始计时，delivery.includingSetupMs 还包含换页、等待渲染、初态读取和来源表绘制。两者不相加。浏览器启动和外部评分都不计入。

## 接入

下例假定 app 提供独占渲染环境，callbacks 提供 SwitchSession 所需的其余授权、截图、识别和提交回调。只给宿主持有管理器和写入权。

```python
from panel_owner import PanelOwner
from reflexloop_switch import SwitchSession

panel = PanelOwner(settled=app.render_complete, exclusive_writers=True, locked_returns=True)
async with SwitchSession(visit=panel.visit, return_lease=panel.reservation, **callbacks) as session:
    await panel.update(lambda: app.show(first_view), navigation=True)
    result = await panel.execute(session.run_rows, reuse_choice=True, allow_local=True)
    if result["status"] in ("changed", "already") and not result["closed"]:
        await panel.update(lambda: app.show(second_view), navigation=True)
        result = await panel.execute(session.run_rows, reuse_choice=True, allow_local=True)
```

- update 接受一个异步写入函数。只有实际导航才传 navigation=True。写入后异步 settled 必须确认渲染完成并返回 True。弹窗和刷新用普通 update，会取消本次返回资格。
- execute 包住一次完整的会话请求。只在导航后第一项请求短暂提供凭证。关闭 locked_returns 仍可使用相同的写入管理。提前观察的请求沿用已有的观察流程。
- 并发写入会被拒绝并撤销凭证。宿主在失去控制前同步调用 panel.invalidate()。取消、未完成的 I/O、渲染失败或效果不明会使管理器退役。遇到 handoff 或 inspect 停止自动执行。对可能已经发出的输入须独立核实，不能盲目重试。
- 连接新的应用、账号或会话时重新创建管理器。具体接线和页面生命周期事件见 [Preview](../../row_practice.py)，故障测试见 [test_panel_owner.py](../../test/test_panel_owner.py)。

## English

Use one PanelOwner for one session on a trusted, reversible surface. Every unrelated writer must cooperate on the same asyncio loop. The host must exclude other input, independent navigation, timers, animations and background updates through verification. Only opt in when these conditions are already enforced. This class cannot freeze an OS, an ordinary website or a shared desktop. A frame barrier alone cannot establish exclusivity.

Run the two commands above with the [Python two-view setup](PYTHON-SCREEN-ROWS.md). Both use isolated Chromium, local Apple Vision and scripted teachers. Step 10 returns to B to open Chat after a previous request opened Mail. Only a protected return to the latest verified image of a different panel qualifies. Watch requires two matching live observations within 250 ms. First visits still require at least four samples over at least 300 ms. All other source checks, permissions, dispatch guards and effect checks remain in force.

Pass the synchronous visit and reservation callbacks to SwitchSession. Use update with an async writer and navigation=True for actual transitions only. The async settled callback must return exactly True after rendering. A regular update such as a notice discards return eligibility. Wrap a whole session request in execute. A fresh reservation lasts for one request and is always revoked on exit. The opt-in shortcut defaults to off. The earlier queued observation interface retains its own checks.

A concurrent writer is rejected and revokes the reservation. Call invalidate synchronously before releasing ownership. Cancellation, pending host I/O, unsettled rendering and uncertain effects retire the owner. Stop on handoff or inspect. Verify uncertain effects independently before considering any further action. Replace the owner and session when changing applications or accounts.

Append --trace to inspect watch.samples for identity observations, delivery.panelCaptures for all destination screenshots and delivery.grants for permission requests. Compare delivery.totalMs for the task or delivery.includingSetupMs for the same task including navigation, rendering, initial state and source drawing. Neither includes browser startup or external scoring.

License · MITNC-1.0
