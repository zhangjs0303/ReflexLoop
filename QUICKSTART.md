# ReflexLoop CU 2.0.1

[中文](#中文) · [English](#english) · [Source](https://github.com/zhangjs0303/ReflexLoop) · [MITNC-1.0](https://github.com/zhangjs0303/ReflexLoop/blob/main/LICENSE)

## 中文

### 2.0 本地预览 · 看其他 Agent 操作

在新虚拟环境中运行 `python -m pip install '.[motor]'`。使用本地 wheel 时执行 `python -m pip install './reflexloop_cu-2.0.1-py3-none-any.whl[motor]'`。运行 `reflexloop motor demo` 检查移动图标与重复目标。试用 Mac 旁观器时运行 `reflexloop motor watch`，从列表选择一个无敏感信息的窗口。无需圈选按钮。默认 180 秒，只观察原生左键单击。需要 macOS 14.2+、Swift、屏幕录制与输入监控权限。可用 Ctrl+C 停止。

旁观器不会点击。它无法区分人在点还是代理在点。局部图块和场景摘要保存在本机 `~/.reflexloop/motor`。用 `reflexloop motor forget --app 应用标识 --goal observe --confirm` 删除一个分区。直接调用 DOM 或 AX 的代理可接入 `reflexloop-cu/motor` 或 Python 的 `MotorMemory`。[使用说明](docs/motor.md) · [协作接口](docs/agent-link.md)

ReflexLoop 从已验收的操作中学习重复选择。例如，连续几单都要“从合格报价里选最高分”。新单换了行序，程序会按当前数据重新算。规则还不确定时继续问你的代理。每次输入仍由宿主授权并验收。

### 一分钟试跑

在 macOS 或 Linux 的仓库根目录运行。基础示例只需 Python 3.10+，没有第三方运行时依赖。如果拿到了离线安装包，在解压目录把安装命令替换为 `python -m pip install --no-index ./reflexloop_cu-2.0.1-py3-none-any.whl`。

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install .
reflexloop demo
reflexloop doctor
```

命令找不到时可用 `python -m reflexloop demo`。脚本会在内存里处理五张草稿，每张都要打开两栏、各选一行。前几单由脚本教师选，确定唯一规则后先在后台猜，猜对且样本有变化才会接手。遇到新情况可再问教师，或者停下等检查。

```text
Draft 1: 4 teacher, 0 local
Draft 2: 4 teacher, 0 local
Draft 3: 4 teacher, 0 local
Draft 4: 2 teacher, 2 local
Draft 5: 0 teacher, 4 local
```

这些次数来自固定示例，不代表真实模型的提速。所有 demo 均为离线合成任务，未连接真实代理。doctor 只检查安装文件、可选模块和工具版本。没有安装 Pillow 或 Playwright 不影响基础示例。

### 接入自己的任务

安装包统一从 `reflexloop` 导入。仓库旧示例里的 `from reflexloop_draft import DraftSession` 等写法用于直接运行源码。请在同一个进程中只使用一种导入方式。安装使用普通 `pip install .`，当前构建不支持 editable 安装。

| 你拥有的接口 | Python 入口 | 还需要什么 |
| --- | --- | --- |
| 已有状态和动作回调 | `DesktopPractice`、`Checklist`、`FragmentMemory` | 仅 Python |
| Playwright 表格、跨页草稿 | `DraftSession`、`DraftRoutine` | Node.js 20+、Python Playwright 和浏览器 |
| 可逆开关、独占输入 | `SwitchSession`、`RowSource`、`ScreenSource` | Node.js 20+ 与宿主提供的截图、定位、状态读取和授权 |
| 屏幕图像与代理回调 | `ScreenshotTarget`、`run_pixels`、`practice_with_target` | Pillow，内置原生示例另需 macOS、Swift 与 Apple Vision |

用 [完整的 Python 宿主示例](https://github.com/zhangjs0303/ReflexLoop/blob/main/python/reflexloop/example.py) 接入自己的代理。安装后可直接运行 `python -m reflexloop.example`。先保留它的 `Draft.read` 和 `Draft.press`，只换掉两个教师函数。下面是核心调用，变量和回调都在完整示例中定义。

```python
from reflexloop import DesktopPractice

memory = DesktopPractice(goal=GOAL, steps=STEPS, authority=current_owner,
                         review=review, reversible_draft=True)
# Reuse this instance across records with the same goal, owner and policy.
result = await memory.run(host, record=record, authorize=authorize,
                          choose_section=section, choose_row=choose,
                          permit=permit, verify=verify)
```

1. `authority()` 同步返回当前权限标识。切换账号或策略时改变标识，隔离旧记忆。每张新单使用唯一 `record`。
2. `read()` 返回带版本的状态。教师回调选择当前可见的完整标签。宿主在 `press` 内核对版本和时限，独占执行，任何不确定都拒绝。
3. `permit` 决定这步能否执行，`verify` 检查最终状态，`review` 独立判断业务答案。只有确认成功才学习。遇到异常先检查实际界面再决定如何继续，禁止盲目重试。

浏览器与 Mac 示例在同一虚拟环境中按需安装依赖。浏览器示例使用无头 Chromium，Mac 示例使用私有离屏控件。

```sh
# Node.js 20+ on PATH
python -m pip install 'playwright>=1.50,<2'
python -m playwright install chromium
reflexloop demo browser
reflexloop demo browser --direct

# macOS with Swift
python -m pip install 'Pillow>=10'
reflexloop demo mac
```

源码安装也可选 `python -m pip install '.[browser,pixels]'`。浏览器二进制仍需单独安装。加 `--json` 可查看逐单结果，浏览器或 Mac 加 `--direct` 则全部询问脚本教师。

### Node.js

使用 Node.js 20+。在仓库根目录执行 `npm pack --ignore-scripts`，将生成的 `reflexloop-cu-2.0.1.tgz` 复制到自己的项目。已有压缩包可直接在该项目里执行以下命令。

```sh
npm install --offline --no-audit --no-fund --ignore-scripts ./reflexloop-cu-2.0.1.tgz
node -e "console.log(Object.keys(require('reflexloop-cu/playwright')))"
# Optional browser example
npm install playwright@1.60.0
npx playwright install chromium
node node_modules/reflexloop-cu/examples/draft.cjs
```

[完整示例](https://github.com/zhangjs0303/ReflexLoop/blob/main/examples/draft.cjs) 用六张日期表演示复用。第五张显示 `agent ready`，仍由教师选择。第六张改用三个新行名，显示 `local ready`，并独立核对勾选项。

| CommonJS 入口 | 用途 |
| --- | --- |
| `require('reflexloop-cu')` | Vision 路由与目标定位。只用这一层也可以安装独立的 `reflexloop-vision` 包 |
| `require('reflexloop-cu/playwright')` | `attachDraftTable`、`attachSwitchPanel` 和草稿记忆 |
| `require('reflexloop-cu/switch')` | `createSwitchPilot` 和 `createHarnessSwitchPilot` |
| `require('reflexloop-cu/cue')` | `createCueRouter` |
| `require('reflexloop-cu/harness')` | 显式连接外部教师。真实截图发送需单独授权 |

### 失败后怎么办

- 仅在可逆、独占、能够核对结果的界面使用。提交、付款、删除和发信均应留在这套自动操作之外。
- 持久化的 DraftRoutine 返回 `inspect` 时先停止。核对 `checkpoint.committed` 与 `checkpoint.published`。后者为 `False` 表示未发布，`True` 表示已获写盘确认，`None` 表示无法确定。已经写盘仍可能在最后一次复核时失权，不能据此当作任务成功。
- 开关进程在全部配置通过后才消耗旧记录。启动写入失败会尝试恢复。强行终止进程或恢复时磁盘再次报错，仍须人工检查两份存储。不要手删锁后盲目重跑。
- Harness 的最终答案须为符合动作格式的单个 JSON 对象。重复键会触发 `harness-answer`，无论是决策还是复核。

## English

### 2.0 local preview

Install with `python -m pip install '.[motor]'` and try `reflexloop motor demo`. For observation use `reflexloop motor watch` on macOS 14.2+ with Swift, screen recording and input monitoring permissions. Select one non-sensitive window. The default session lasts 180 seconds. Only native single left clicks are paired. Human and agent clicks on that window are indistinguishable. Local patches in `~/.reflexloop/motor` can contain private information. No input is generated. Integrate through `reflexloop-cu/motor` or Python `MotorMemory` when the host does not emit native mouse events.

ReflexLoop learns recurring choices from independently checked work. The host still owns permissions, input and outcome verification. Use isolated, reversible drafts only. Keep external effects such as sending, purchasing and deletion outside this loop.

**Python 3.10+**. In a clean virtual environment, run `python -m pip install .` from the checkout or install the supplied wheel with `python -m pip install --no-index ./reflexloop_cu-2.0.1-py3-none-any.whl`. Use a regular install. Editable builds are unsupported. Run `reflexloop demo` and `reflexloop doctor`. The built-in example needs no browser, Node, model or screen access. It uses 4, 4, 4, 2 and 0 scripted teacher decisions across five drafts. These counts do not measure provider latency.

Start with the [Python host](https://github.com/zhangjs0303/ReflexLoop/blob/main/python/reflexloop/example.py). Import from `reflexloop` only. Replace the section and row decision callbacks first. Keep the owner, revision, deadline, permission and independent review checks. Give each new draft a unique ID. A local hit still needs host approval. Stop and inspect uncertain results before any retry.

**Optional adapters**. For `DraftSession` and `DraftRoutine`, install Node.js 20+, Python Playwright and Chromium using the commands above. Try `reflexloop demo browser` and compare with `--direct`. The image adapter needs Pillow. The private `reflexloop demo mac` also needs Swift and Apple Vision. All demos stay offline and use scripted decisions. Attaching an external provider is a separate opt-in.

**Node.js 20+**. Run `npm pack --ignore-scripts` at the repository root. Install the local tarball in a separate project as shown above. The root exports Vision. The CommonJS subpaths are `/playwright`, `/switch`, `/cue` and `/harness`. The included Playwright example reaches `agent ready` on draft five and performs the sixth choice locally on a new set of names.

**Recovery**. In a persisted routine, check the status and `checkpoint.committed`. A final authority change can leave `published=True` with status `inspect`. An unknown disk outcome is reported as `None`. Switch startup validates both stores before consuming evidence and attempts rollback on a write failure. Two files cannot guarantee atomic recovery after a forced process stop or a second disk failure. Duplicate keys in final Harness answers are rejected.

### Verify a build / 复核安装包

Run from a source checkout with Python 3.10+ and Node.js 20+. The test builds an sdist, builds the wheel from that sdist and packs both Node archives. It installs the artifacts in a temporary consumer project, checks runtime file parity, runs the core example and opens both worker processes without input or provider calls.

```sh
python -m pip install build 'hatchling>=1.27,<2'
python tests/installed/check.py
```
