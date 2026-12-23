# 给正在运行的 Python 代理加上选行记忆 / Add choice memory to Python Playwright

[English](#english) · [跨站迁移 / Site transfer](../workflows/SITE-TRANSFER.md) · [跨页 DeepSeek / Shared teacher](../workflows/DRAFT-TEACHER.md) · [看图选页与选行 / Image callback](../workflows/POINTER-AGENT.md) · [自动发现 / Discover pages](../workflows/DISCOVER-PAGES.md) · [多页草稿 / Across documents](../workflows/DRAFT-JOURNEY.md) · [多步操作 / Routines](../workflows/DRAFT-ROUTINE.md) · [跨工单复用 / Record URLs](DRAFT-RECORDS.md) · [单选组 / Radio groups](DRAFT-RADIO.md) · [旁观现有代理 / Observe agent](../workflows/OBSERVE-AGENT.md) · [Python × DeepSeek Harness](PYTHON-HARNESS.md) · [示例](../../draft_practice.py) · [接口](../../reflexloop_draft.py) · [测试](../../test/test_draft_bridge.py) · [页面要求](DRAFT-DISCOVERY.md)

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
- `reuse_choice` 默认关闭。显式开启后，只有规则唯一且通过两次独立旁观核验才接管。最多连续使用五次，下一次要求教师复核。默认在会话内保留最多八个任务，关闭后清除。要跨进程继续学习，使用下面的可选本地记录。

## Python 进程重启后接着练

在 macOS 或 Linux 上可以单独试用。下面每条命令都从空目录开始，每一项启动新的 Python、Node 和 Chromium 进程。结束时清除演示目录。加 `--trace` 可以查看各步的进程号和记录状态。

```sh
python3 tools/cue-choice/draft_practice.py --restart --forget
python3 tools/cue-choice/draft_practice.py --restart
python3 tools/cue-choice/draft_practice.py --restart --direct
```

第一条让每个请求用不同的临时目录。第二条在七次请求中共享同一份记录。第三条共享记录并强制每次问教师。三条命令均独立核对所有复选框。第五和第七项只有第二条允许使用本地规则。这个演示使用脚本教师。进程启动和保存都会花时间，不能据此推算在线模型的加速倍数。

在自己的代码里，向 `DraftSession` 增加 `storage=storage` 参数即可启用。下例的 `private_directory` 是宿主预先创建的可信本地目录，使用规范绝对路径。每个所有者及策略版本使用独立目录。

```python
storage = {
    "directory": str(private_directory),
    "domain": "inbox-policy-v1",
    "retain_evidence": True,
    "retention_ms": 86400000,
}
```

Python 将 `authority()` 返回的所有者标识和 `domain` 绑定到本机记录。使用稳定、非敏感的标识，不传密钥。同一目录切换所有者、策略版本或保留期会拒绝读取原来的经验。不同工作流用 `scope` 区分。Python 与直接使用 Node 的调用者应分配不同的目录。

每次请求只在处理一张表期间独占记录。Python 检查当前授权、派发和页面反馈后，子进程才完成保存。每次成功的持久化结果里，`storage.saved` 指保留的任务数，`storage.blocked` 指是否需要独立核查。记录保留候选规则判断结果、输入及名称等摘要和复查进度，不保存截图、行值原文、点击位置或授权。摘要可能揭示低熵值。密钥和密文保存在同一私有目录，不要上传或共享。

| 遇到的情况 | 应如何处理 |
| --- | --- |
| `vault-busy` | 当前请求未接管。等待上一持有者结束，重新检查当前任务是否仍有效。 |
| `draft-domain-mismatch` | 先确认账号、策略与目录。不要清空另一个所有者的文件。 |
| `inspect` 或 `draft-memory-review` | 检查实际效果。未确认前不能复用或补点。 |
| 确定要从零开始 | 在相同配置、相同所有者的空闲会话里调用 `await session.erase_memory()`。这会删除整个记忆目录内本工具的记录和密钥，涉及所有 scope。 |

首次创建后默认保留一天，范围为一秒至三十天，保存不会延长有效期。到期限制复用，不提供定时物理删除。异常断电或强杀子进程可能遗留锁文件。先确认旧进程已退出并独立核查最后一次动作，再改用新目录。更多限制见[存储说明](DRAFT-RESTART.md)。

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

Use only trusted, reversible draft checkboxes with no external side effects. Return control on handoff. Inspect any possible effect on cancellation, uncertain dispatch or inspect. Never retry blindly. A retired session cannot continue. The browser remains yours on exit. By default, evidence lives only in this session.

### Optional persistent evidence

On macOS and Linux run the three `--restart` commands above. Each step starts fresh Python, Node and Chromium processes. The first mode uses separate temporary directories, the second shares evidence within the batch and the third always asks the scripted teacher. Each command starts cold and cleans up at the end.

Pass the example `storage` dictionary into DraftSession to retain local records. Use a trusted absolute parent directory dedicated to one account and policy. The owner identity, domain and retention window must match. Separate workflows with scope. A success receipt includes the number of retained contexts and a blocked flag. No screenshot, raw row value, grant or click coordinate is saved. Protect the private directory including its key and fingerprints. Successful writes do not extend the original retention window.

A busy journal prevents competing requests. Check the actual page before any retry after a disconnect. A cancelled or unconfirmed transaction may require independent review. After review, an idle session with the same account and options can explicitly call `await session.erase_memory()` to erase all scopes and the local key. A killed worker may leave a lock. Confirm it has stopped and inspect the last effect before starting cold elsewhere.

MITNC-1.0
