# ReflexLoop 2.0 旁观学习

你给观察器选一个窗口，让原来的 Agent 照常操作。它会尝试回答一个具体问题。

> 刚才那个图标换了位置，下次 Agent 动手前，我能不能先找到它？

不用预先圈按钮。你也不必告诉观察器图标的名字。程序自己搜索画面，保留出现过的局部图案。它不知道游戏里的技能效果、道具价格或该做什么任务。它没有输入接口。

## 从哪里开始

| 你的情况 | 接入方式 | 能看到什么 |
|---|---|---|
| 别的 Agent 正在 Mac 上用鼠标操作，没法改它的代码 | [单窗口旁观](window-observer.md) | 可见窗口里的稳定左键单击、局部变化、提前预测 |
| 你能修改 Agent 的点击接口，或它直接调用 DOM、AX | [Node 接入与 Playwright 示例](agent-link.md) | 操作者的截图和真实落点，可选独立结果验收 |
| 你在用 Python，能取得点击前后两张 PNG | 下面的 MotorMemory 接口 | 相同的本地学习和预测逻辑 |

安装基础包后还需要 motor 依赖。在仓库里用 `python -m pip install '.[motor]'`。拿到本地发行包则进入解压后的目录执行以下命令。安装依赖可能需要包源，旁观过程不会上传画面。

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install './dist/reflexloop_cu-2.0.0-py3-none-any.whl[motor]'
reflexloop motor demo
reflexloop motor permissions
reflexloop motor watch
```

Mac 原生旁观要求 macOS 14.2+ 和 Swift 编译器。第一次会在当前用户目录缓存 Swift 助手。命令行版在“系统设置 → 隐私与安全性”里检查实际启动程序的屏幕录制与输入监控权限。两个权限都是系统级的，本工具的实现只为选定窗口读取图像，只为目标进程监听左键按下、抬起和拖动取消。无需键盘内容、音频或输入控制。停止使用后可自行关闭权限。

## 三分钟试用

1. 把目标窗口留在一块显示器上，避开账号、聊天、验证码和支付页面。启动 `motor watch`，输入窗口号。选窗是指定观察范围，无需指定按钮。
2. 切回目标窗口，确保完全可见。请原 Agent 独自完成一小段可撤销、可以重复的操作，让画面有时间稳定。不要移动窗口或同时手动点击。默认 180 秒后结束，可用 Ctrl+C 提前停止。
3. 看终端里的“配对”“保留”和“提前命中”。配对表示找到了点击前后的稳定画面。保留表示学到了可辨认的图案。提前命中只统计在点击前已完成预测且输入吻合的样本。分母为零说明还没有可比较的预测。

原生观察模式能看到发往目标进程的鼠标事件。脚本如果直接调用按钮逻辑，可能没有这些事件。此时用协作接口。过快的操作、持续动画、重复图案、遮挡或缩放也会导致漏记或放弃预测。

## 它怎么学

第一次实际单击给出了学习信号。程序从落点附近向外取图，直到局部纹理足以同时辨认横向和纵向位置。它会回到原画面检查能否唯一找到这个图案。太弱、重复、没发生可见变化或只有远处动画的被动样本会被放弃。

下一张图先比较窗口大小和粗略画面。相容时，在整幅图里重新寻找这个图案。多个位置相似、不同模板预测冲突或画面变化过大时，返回 `abstain`。它不按上一次点过的坐标重放。

| 输出 | 可以怎样解读 |
|---|---|
| `abstain` | 没有唯一、足够一致的候选，仍由原 Agent 判断 |
| `shadow` | 从过往画面推测的图内位置，适合与操作者的下一次点击核对 |
| `suggestion` | 有外部独立验收和跨位置证据的建议，仍由原 Agent 负责决策、授权和输入 |

纯旁观得到的反馈始终为 `unknown`。只有协作方独立确认结果后才能提供 `verified`。一条图案记录需要至少三个不同的已核验轮次、其中至少两轮提前猜中，并且图案中心确实换过位置。位置按 8 像素分格，至少一轴跨过四格。屏幕角落的像素抖动不会代替这项条件。轮次独立性由调用者负责。这些阈值是工程设置，不能把候选解释成概率或安全保证。

预测只对下一次相同 PNG 的观察有效，最长 30 秒。过期或换图的记录可以事后学习，不计提前命中。明确的否定会移除相应的唯一图案，歧义反例会撤回相关建议。相同外观也可能有不同业务含义，尤其是弹窗、数字或技能状态改变时。

## Python 接口

下面的变量来自调用方。实际点击坐标由 Agent 自己决定。只把同一个窗口、同一回合和同一尺寸的截图配成一对。两张图都要使用左上角为原点的 PNG 像素坐标系。原操作如果取消或失败，不重试，调用 `memory.cancel_prediction()`。

```python
from pathlib import Path
from reflexloop import MotorMemory

with MotorMemory(app=app_id, goal=task_id,
                 store=Path.home()/".reflexloop"/"motor") as memory:
    before = capture_selected_window_png()
    guess = memory.predict(before)
    x, y = agent.choose(before)
    agent.authorize_and_click(x, y)
    after = capture_when_settled_png()
    event = memory.observe(before=before, after=after, x=x, y=y,
                           episode=run_id, outcome="unknown")
    print(guess["kind"], event["learned"], event["matched"])
```

正式的交互实现需要自行在输入前重新核对权限和画面。只读预测本身不能授权点击。跨多个步骤时让每一步都由原 Agent 独立决策。

## 保存、复查与清理

同一个应用和目标共用一份记忆，最多 32 个视觉模板。默认目标为 `observe`，可以用 `--goal` 分开不同任务。切换账号或意图时请更换分区。每个分区只允许一个写入进程，先结束观察再查状态。将下面的应用标识换成窗口列表里显示的 bundle ID。

```sh
reflexloop motor status --app org.example.sample --goal observe
reflexloop motor predict --app org.example.sample --goal observe < selected-window.png
reflexloop motor forget --app org.example.sample --goal observe --confirm
```

默认目录为 `~/.reflexloop/motor`。持久化使用 POSIX 独占文件锁，数据目录权限 0700，文件 0600。文件包含点击局部的原色图块（边长 19–145 像素）、16×12 量化画面摘要、核验轮次摘要、粗略位置格和计数。小图可能含文字，文件没有额外加密。整窗截图通过本机管道或函数参数传递，不写入记忆文件。不要把记忆目录提交到代码仓库。省略 Python 的 store 参数可只用内存。

## 给协作 Agent 的一句话

> 你照常决定和操作，只做当前允许的可撤销步骤。旁观器不控制鼠标，你无需给它标框。如果用原生鼠标，请保持这个窗口在前台，画面稳定后再单击。遇到不确定的结果不要把它标成成功。

## English

Pick one foreground window with `reflexloop motor watch`. A separate operator acts as usual. Actual left clicks supply the example positions. The observer learns local appearance and predicts on fresh frames. No target list, game metadata, model key or browser DOM is required. The macOS listener cannot identify which operator sent a click. Direct DOM and accessibility actions may produce no mouse event.

Passive evidence yields shadow predictions. A host may supply independently verified outcomes through [the agent bridge](agent-link.md). Advisory suggestions require three distinct verified episodes, two prospective agreements and evidence of target relocation. Neither mode sends input. See [single-window observation](window-observer.md) for permissions, timing and failure modes. Keep private image patches local. Run the synthetic demo first. Performance in a live game remains unmeasured.
