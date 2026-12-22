# 给正在运行的 Python 代理加上选行记忆 / Add choice memory to Python Playwright

[English](#english) · [示例](draft_practice.py) · [接口](reflexloop_draft.py) · [测试](test/test_draft_bridge.py) · [页面要求](DRAFT-DISCOVERY.md)

你的 Python 程序继续持有 Playwright 页面、模型连接和权限判断。ReflexLoop 通过本机管道调用一个 Node 子进程，在重复任务中学习如何选择一行。成熟后直接在当前数据上运算，逐次交给 Python 审核。目标不明确、数据打平或到达复查次数时再问教师。

## 先试七张表

在仓库根目录，用装有 Node 和 Python 3.10+ 的环境执行。仅 Python 侧需要 Playwright。可在虚拟环境中安装。

```sh
python3 -m pip install playwright==1.60.0
python3 -m playwright install chromium
python3 tools/cue-choice/draft_practice.py --direct
python3 tools/cue-choice/draft_practice.py
```

两条命令都只打开本地离线页面。教师是一个 Python 排序函数，不调用大模型。第一条每次问教师。第二条允许复用。每次请求都使用新页面，代码独立核对每个复选框的最终状态。

| 步骤 | 第二条命令应看到的行为 |
| --- | --- |
| 1–4 | 先排除固定行和固定名字，再核对两个新输入 |
| 5 | 最高分不可选。根据当前有效标记，在合格项里选出最高分 |
| 6 | 表格数据完全相同，指令改为最低分。重新问教师 |
| 7 | 换三个新名称，切回最高分。继续先前的本地选择 |

加 `--trace` 获取 JSON。`hostMs` 计从 Python 接到请求，经过管道、决策、授权、DOM 操作到页面句柄释放的时间。`totalMs` 还计入启动、准备页面、评分和关闭。少问两次本机排序函数未必能省时间。

## 接入现有页面

把仓库的 `tools/cue-choice` 加入 Python 模块路径。以下示例需要调用方提供只读的 agent 和可信的 policy。一个会话可跨多个页面，调用方要顺序处理，保证没有其他操作者。每次都重新确认页面归属。

```python
from reflexloop_draft import DraftSession

async def run_queue(requests, agent, policy):
    async with DraftSession(
        scope=policy.workflow_version,
        authority=policy.current_owner,
        reversible_draft=True,
        decide=agent.choose_label,
        approve=policy.allow_choice,
    ) as session:
        async for page, caption, instruction in requests:
            if await policy.allow_surface(page, caption, instruction) is not True:
                return {"status": "handoff"}
            result = await session.run(
                page, caption=caption, instruction=instruction,
                on=True, reuse_choice=True, dispatch_within_ms=15000,
            )
            if result["status"] not in ("changed", "already"):
                return result
    return {"status": "done"}
```

- `scope` 是工作流和策略版本标识。`authority()` 同步返回当前所有者标识，应当随账号或授权变更而失效。两者都是非敏感、非空字符串。不要传密钥。切换账号、教师、业务含义或策略要另开会话。
- `decide(task)` 异步返回完整行名或 `None`。任务提供指令、期望勾选状态、当前可见行和类型化数值。不要使用展示顺序猜测字段。列识别依赖原生 HTML 语义。表题来自可信任务，运行时逐字核对。
- `approve(task, goal, mapping)` 是每次决策后运行的异步策略函数，包括本地选择。只有实际布尔值 `True` 才放行。可以检查目标、列名、资格条件和当前权限。它无法替代前置页面授权。回调必须只读，避免阻塞事件循环。
- `reuse_choice` 默认关闭。显式开启后，只有规则唯一且通过两次独立旁观核验才接管。最多连续使用五次，下一次要求教师复核。会话内最多保留八个任务，关闭后清除。这个 Python 接口尚未接入[跨进程记录](DRAFT-RESTART.md)。

## 让现有看图模型担任教师

在构造会话时去掉 `decide`，传入 `allow_screenshots=True, decide_from_image=choose_image`。只在整个视口都允许本地截图且目标表格可以交给该模型时开启。外发前单独取得许可。

```python
async def choose_image(png, goal):
    label = await agent.read_label(png, goal)
    return {"op": "select", "text": label} if label else {"op": "stop"}
```

Python 截取完整视口，通过私有管道送到本机 Node 子进程裁剪。图像回调只收到表格 PNG 和请求文字。截图上限 8 MiB。模型还可以返回裁剪图内复选框的内部像素坐标。代理提议的位置只用于确定行，最终由 Python 在原始页面句柄上执行固定脚本。熟练时不截图，仍从网页读取新值，并在激活前后重新核验。授权回调能看到结构化数据，应放在本地可信端。

## 何时停下

仅适用于可信、可撤销、不会提交或改变外部业务状态的独立原生 HTML 草稿复选框。DOM 激活产生的点击事件为 `isTrusted=false`。此接口不控制系统鼠标，也不能处理游戏画布。列含义或业务规则发生变化时，由宿主明确更换工作流版本。

`handoff` 表示放弃本次操作，`inspect` 表示需核查可能已经发生的效果。出现 `retired` 或 `inspect` 后关闭当前会话。超时、取消或连接中断不能撤回已发出的操作。若调用抛出取消异常，先检查当前页面，禁止自动补点。结束会话只关闭本机子进程，浏览器仍归调用方管理。

## English

Keep the existing async Playwright browser and model client in Python. The local Node worker holds up to eight task contexts per session and uses the same choice learner and renderer as the JavaScript adapter. Run the commands above from the repository root. Both use a scripted teacher and seven offline pages. Step five can run locally. Step six changes the instruction on identical data and asks the teacher. Step seven returns to the original goal. The traces count host time and total batch time. They do not measure model speed.

Add `tools/cue-choice` to the Python module path. The example above expects an async stream of owner-authorized, exclusively controlled pages. Use a non-secret workflow scope and a synchronous owner identifier that changes on revocation. Create a new session on policy or account changes. The async teacher returns one exact visible name. An independent async policy receives the structured task, proposed goal and current column mapping on every path. Only literal True grants permission. Keep callbacks read-only and cooperative with cancellation.

For an image teacher replace `decide` with `allow_screenshots=True, decide_from_image=choose_image`. Authorize the full viewport for local capture and the table crop for its recipient before starting. The local Node worker receives the viewport PNG and crops the table. The image callback receives only PNG bytes and a goal. Local choices skip screenshots and still read the current DOM. No network listener, remote debugging port or OS pointer is used.

Use only trusted, reversible draft checkboxes with no external side effects. Return control on handoff. Inspect any possible effect on cancellation, uncertain dispatch or inspect. Never retry blindly. A retired session cannot continue. The browser remains yours on exit. This Python bridge retains evidence in one session only.

MITNC-1.0
