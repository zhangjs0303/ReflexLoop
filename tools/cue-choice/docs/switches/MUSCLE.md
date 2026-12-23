# ReflexLoop · 跨面板开关复用 / Switch transfer

[English quick start](#english) · [Playwright 接入](#playwright) · [Python](#python)

把上游任务压成一句“将指定项设为开或关”。第一次由原有的视觉代理读图，控制器核对输入前后是否只有目标发生变化。通过另一控件上的独立核验后，控制器可以自己认出已验证的开关指示器。换面板时重新定位每个目标。不会记住上一页的点击坐标，也不会学习该替用户选择什么。

[截图定位与本地 OCR / Screenshot labels](SCREENSHOT.md) · [跨面板回放 / Offline replay](../../samples/transfer.html)

## 先自己试

保留源码树的相对路径，在仓库根目录执行。需要 Node.js 20+、Playwright 和 Chromium。已配好环境可直接运行最后一行。首次安装会访问软件源。演示运行时在隔离的离线页面中点击，不连接模型、不动系统鼠标。

```sh
npm install --no-save --package-lock=false playwright@1.60.0
npx playwright install chromium
node tools/cue-choice/playground.cjs
```

macOS 也可双击 `tools/cue-choice/playground.command`。界面可以切换中英文。查看每次请求的读图数、点击数和实际落点。不要直接打开 `tools/cue-choice/templates/playground.html`，它需要本地驱动。只想看回放可以直接打开 [Watch 演示](../../samples/watch-panels.html)。

1. 从冷启动依次请求打开 A 的 API、VPN、DNS。前两次提供已复核变化，第三次由另一个开关检验，状态成为 active。
2. 切到 B，打开 Mail，再要求打开已开启的 Push。第一次应产生一次点击，第二次应为零次，两次都应当零教师读图。
3. 先在 C 关闭 Gold，让页面稳定。插入提示并请求打开 Gray。看它停下来。移除提示后发出新的 Mint 请求，不应补点 Gray。
4. 重置后换一组名称或自主调整顺序。先问已经满足的项不会增加教学证据。新页面没有同款指示器时应当交权。

此处的教师是本地测试替身，读取真实 HTML 勾选值。它让你在没有账号和费用的情况下观察控制流。实际模型等待时间要另行测量。演示开启了 `learnFromPeers`，可从不同开关的两次已核验变化学习。默认库设置要求同一个控件先后经历相反变化，两种情况都需要另一控件独立核验。不为凑样本主动反复拨动开关。

### 后台运行和留痕

```sh
node tools/cue-choice/practice.cjs --save new-local-run
node tools/cue-choice/practice.cjs --interactive
```

第一条指令在新建目录保存逐步 PNG 和 `steps.jsonl`，已存在的路径会被拒绝。第二条可逐行输入下列请求。也可用 `--labels names.json` 指定三组 4、3、4 个互不重复的短标签，或改用 `--stdio` 每行发送一项 JSON，例如 `{"panel":"B","text":"Mail","on":true}`。

```text
A API on
A VPN on
A DNS on
B Mail on
B Mail on
C Gold off
C Gray on show
C Mint on hide
quit
```

[返回熟悉面板时怎样缩短等待 / Faster returns to a reserved panel](../rows/LOCKED-RETURNS.md) · `--locked-returns`

<a id="prepare"></a>

## 提前看新面板 / Prepare a panel

如果代理正根据独立的任务上下文决定下一步，可以让本地定位器同时观察刚打开的面板。必须已在 A 通过核验，宿主已切换到新的授权访问、允许读取画面，且本地 OCR 不会外发图片。默认关闭。准备阶段不传目标、不问教师、不申请点击。正式请求重新截图，比较访问号、版本和原图字节，重新解读开关状态并逐次申请权限。

在上面的交互命令中，先完成 A 的三项，再逐行执行下方命令。也可以在 `--stdio` 下发 `{"op":"prepare","panel":"B"}`。只有 `prepared` 才表示观察成功。遇到其他状态先停止检查。

```text
prepare B
B Mail on
B Push on
```

命令行示例把两段串行运行，便于核对花销。使用 `--save NEW_DIRECTORY` 时，`preparations.jsonl` 单独记录导航、准备工作和 OCR 次数，`steps.jsonl` 记录收到目标后的操作。准备记录的外层耗时含练习页切换。正式请求中的 `result.preparation.elapsedMs` 是相同准备阶段的核心耗时，不应重复相加。串行时两段都要计入。并行时从两项工作开始到最终验收测整段墙钟时间。准备过期、取消或白做也要计入。

Use the split `prepare()` API only when the host owns the gap between calls. It must exclude every other request in that gap. For an integrated operation, use the planned request below.

A prepared candidate is single use. The default freshness limit is 3 seconds, configurable from 1 to 10,000 ms. The interactive demo uses 10 seconds. The limit applies when the next request matches a fresh capture. The request has its own dispatch deadline. A mismatched visit, frame, version or expired candidate stops the request and clears the skill. On cancellation or a discarded plan close the session. Do not send a replacement action until recovery has been checked. If you always run both stages in sequence, preparation can add work.

The CLI writes `preparations.jsonl` separately from `steps.jsonl`. Count preparation including discarded work. A shorter post-goal interval alone cannot establish an end-to-end improvement. The same preparation appears again as metadata on the consuming request. The `raster` counters refer only to normalized images pinned and reused within that particular pilot operation. They exclude the browser and the OCR engine.

<a id="planned"></a>

## 让观察与决策同时开始 / Plan and observe together

上游已有独立任务信息时，用一次 `runPlanned` 或 `run_planned` 同时启动决策与观察。比如，代理可以在用户授权的预览面板上找控件，同时解析另一份已经拿到的偏好设置。控制器只给决策回调取消信号，Python 使用协程取消。回调不应操作界面、另发输入或读取同一窗口。决策依赖本次 OCR、需要确认或涉及不可逆操作时，不要使用此接口。

- 操作从第一步开始占用同一个控制器，计时包含规划和识别。不要再调用 `prepare()`。默认 `allowLocal` 关闭。只有宿主能明确允许本地执行。
- 由宿主提供同步递增的任务版本号。用户改主意、目标失效或授权范围改变时立即递增，即使画面仍然相同。版本在执行前变化则不再点击，执行后变化则需人工或独立检查，不补点。
- 模型输出只允许目标文字和布尔值。缺省、拒答、额外参数或无效类型都会停止。宿主仍独立核对全量清单和点击授权。未学会的界面可能继续调用原有读图教师。
- `overlap: false` 先等决策完成再读取画面。两种模式都会在决策和识别会合后重新取图。不要在真实账号上试用。

```js
// The trusted task queue owns the generation number and the immutable input.
async function applyNext(pilot, queue, decideFromContext) {
  return pilot.runPlanned({
    decide: ({signal}) => decideFromContext(queue.input, {signal}),
    revision: () => queue.generation,
    allowLocal: true, overlap: true,
    timeoutMs: 30000, dispatchWithinMs: 15000
  });
}
```

```python
async def apply_next(session, queue, decide_from_context):
    return await session.run_planned(
        lambda: decide_from_context(queue.input),
        revision=lambda: queue.generation,
        allow_local=True, overlap=True,
        timeout_ms=30000, dispatch_within_ms=15000,
    )
```

The planner returns exactly `{text: "Mail", on: true}` in JavaScript or `{"text": "Mail", "on": True}` in Python. A decline or invalid answer stops the request. Use a synchronous, nonnegative, monotonically increasing safe integer for the task revision. Change it on every meaningful change of intent. The Python bridge checks it locally, including at the final commit. Use a trusted callback that does no UI work. A canceled request cannot guarantee that an external model service has stopped computing.

The controller holds one lease from planning through verification. The time budget for dispatch includes the wait for both inputs. Treat `inspect`, pending I/O or a closed bridge as a stop requiring independent inspection. Do not automatically retry a handoff. Close the session when discarding a plan.

When available, `timing` gives planner and observation intervals in milliseconds since entry to the Node controller. `overlapMs` is the length of their intersection. It includes waits and scheduling. A canceled interval ends at cancellation. Check `plannerSettled`, `delivered` and `scanFinished` before interpretation. Observation includes the initial capture, Watch, and any learned layout read. Cold-start teaching follows the join. `elapsedMs` includes the controller's final checks. For Python prefer `wallMs` for user-visible time including transport. The timing fields do not include the caller's navigation or upstream queueing. Measure those separately. Overlap alone cannot establish a speedup.

如果上游还要重复决定选哪一项，可以在目标规划阶段接入[表格选择器 / Row selector](../rows/ROWS.md)。它使用单独的授权和记忆，允许两层分别交还给代理。

<a id="memory"></a>

## 关掉程序后还能认出来吗？ / Recognize a switch after restart

默认退出就忘记。想保留一次练习的成果，可以只存开、关两个小图案。新进程从 `recheck` 开始，重新定位控件并请求授权。目标已经满足时，系统保持原状，继续等待。只有一次实际需要的切换通过教师前后核验，才允许后续请求在本地判断。无需额外拨动开关来训练。

在 macOS 或 Linux 上，从仓库根目录运行。每条管道会启动一个新的无头浏览器。示例用网页标签和模拟教师。macOS 可以在两条命令上都加 `--pixels` 改用本地截图 OCR。

```sh
D="$(mktemp -d)" || exit 1
printf '%s\n' 'A API on' 'A VPN on' 'A DNS on' 'remember' |
  node tools/cue-choice/practice.cjs --interactive --memory "$D"
printf '%s\n' 'B Push on' 'B Mail on' 'B Chat on' 'C Gold off' 'quit' |
  node tools/cue-choice/practice.cjs --interactive --memory "$D"
node -e "require('./tools/cue-choice/indicator-store.cjs').clearIndicators(process.argv[1])" "$D"
```

| 新请求 / New goal | 预期行为 / Expected behavior | 模拟教师读数 / Test reads |
|---|---|---:|
| B Push on | 已开启，保留复核状态 / Already on, still checking | 2 |
| B Mail on | 切换后核验，允许复用 / Confirm a real change | 2 |
| B Chat on | 本地判断 / Local | 0 |
| C Gold off | 新布局重新定位 / Local on a fresh layout | 0 |

**接入。** 在下面的 `attachSwitchPanel` 选项里加入 `memory`，或传给 `SwitchSession(..., memory=memory)`。底层 JS 接口要求同时启用 `pairedMarks` 和 `watchVisit`。自己分配独立目录和稳定的非敏感标识，隔离账号、界面版本和授权策略。教师、输入权限、目标和界面清单都要由本次会话重新提供。

```js
const memory = {directory: privateAbsolutePath, domain: 'sandbox-panel-v1', retainCrops: true};
// After successful work in the active stage, with no outstanding requests
await pilot.saveAndClose();
```

```python
memory = dict(directory=private_absolute_path, domain="sandbox-panel-v1", retainCrops=True)
# Inside the async context, after activation
await session.save_and_close()
```

**保存与删除。** 每次成功打开就消耗上一次保存的模板。只有显式执行 `remember`、标准输入协议的 `{"op":"remember"}` 或上述保存函数，才会在退出时留下下次可用的模板。普通关闭不会保存。最后一行命令清除记录和密钥。清除前请结束所有正在运行的会话。模板默认从保存起 24 小时内可复用，过期时在下次打开丢弃，磁盘上没有定时清理程序。

**What survives.** Opt in on Linux or macOS using an existing private absolute directory outside your repository. A successful checkout consumes the previous template. Only an explicit save from an idle, active session makes it reusable. Ordinary close discards it. A second checkout invalidates the previous writer. Use a distinct directory and non-secret domain per account, surface version and policy. Keep `retentionMs` (default 86400000, allowed 1000–2592000000), peer learning and edge tolerance consistent. Expiry is checked at checkout. The last command above removes the record and key after use.

**Limits.** The sealed record stores two small RGB crops, relative dimensions and offsets, a scope digest, timestamp and generation. Crops can reveal artwork. The local key sits beside the record in `.reflexloop-indicators`. Anyone with access to both can read them. Never share that folder. The unrelated `--save` trace option records full screenshots separately. Each new session must locate and authorize the current controls. A no-op cannot activate the template. One independently reviewed transition checks the indicator on that target. The host must still guarantee consistent meanings across controls. The offline example measures calls to a native test reader. It cannot establish a live-model speedup.

## Playwright

在已有代理中，给受信任的独占预览页指定一个可撤销区域。宿主负责确认界面和授权，不用向学习器提供正确状态或坐标。下面从仓库根目录加载源码，`page`、`getScope` 和 `readVisibleState` 来自你的代理。

```js
const {attachSwitchPanel} = require('./tools/cue-choice/playwright/index.cjs');

async function connect(page, getScope, readVisibleState) {
  return attachSwitchPanel({
    page, rootId: 'rack', kind: 'painted',
    exclusiveReversible: true, sameMarkFamily: true,
    scope: getScope,
    readState: readVisibleState,
    edgeTolerance: true, learnFromPeers: false
  });
}

async function handle(pilot, text, on, signal) {
  const result = await pilot.run({
    text, on, signal, allowLocal: true,
    timeoutMs: 30000, dispatchWithinMs: 15000
  });
  return result; // check status before the next request
}
```

- 每次只允许一个请求。由宿主同步返回 `{epoch:'account-generation-1',visit:0,revision:0,labels:['Trim','Bass','Gain']}`。这些值随真实权限变化，禁止用固定常量代替。账号、权限或含义改变要换 epoch 并重建连接。由宿主完成受信任导航后递增 visit。当前访问内的 revision 只增不减，任何改变操作含义或授权的事件都应可见。labels 是本次允许操作的完整标签集合，不含状态。所有控件必须独立可逆、开关含义一致、指示器属同一家族。附加授权只能用于合成或可信且可冻结的页面。
- `readState({png,text},{signal,guard})` 在本地观察，或按原有授权交给外部视觉教师。返回 `{op:'observed',text,on:true}`、对应的 false，或 `{op:'stop'}`。异步等待前后检查信号并调用 guard。教师将看到完整截图，预览之外不得夹带私密内容。没有默认云服务。
- `kind:'painted'` 对应每个 `button[type="button"]` 通过单个 `aria-labelledby` 关联一个可见外部文本节点。初次学习要求至少三行对齐的方形指示器、相邻标签与另一侧横条。后续面板可以没有横条。自绘按钮必须已由宿主确认为独立开关，不能把任意按钮当作可逆操作。
- `kind:'checkbox'` 支持独立原生 checkbox 和一对一外置 label，学习页可以没有横条。若可信接口可直接读取 checked，优先用原生接口。使用该连接层是为了测试视觉技能的可迁移性。
- 只支持可见、无缩放、无动画的顶层页面，整数坐标、偶数宽高、设备比例 1。容器内的全部控件都要被授权。首面板 3–16 个，后续 2–16 个。过密的文字、错位、遮挡、形状或比例变化可能导致拒绝。对换节点和过期观测有检查，浏览器无法把截图和点击组成原子操作。宿主必须独占输入并保证最后授权到派发期间状态不变。
- `changed` 表示效果已核验，`already` 表示无需输入。遇到 `handoff` 交回上游，不自动重试。只有 `stage:'suspended'` 的少数输入前告警能在同一次访问、原图恢复且版本更新后，接受一条新请求。遇到 `inspect` 或 `pendingHost` 就停止、检查实际状态并关闭连接。结束时执行 `await pilot.close()`。不能用于交易、发送、提交、账号操作或动态战斗。
- Watch 选候选面板，最多四个。布局缓存与技能学习分开。默认不开边缘容差。启用后只允许已知图案里少量符合轮廓条件的像素差异。文字、其余控件、意外弹窗仍须单独检查。内存仅保留在本次连接。

[可运行接入例子与异常测试](../../test/attach-playwright.test.cjs) 在本机仅使用合成页面与测试替身。

## Python

[macOS 自带 OCR 与十步回放 / Use Apple Vision from Python](PYTHON-SWITCH.md)

Python 3.10+ 标准库通过本地标准输入输出连接 Node 子进程。保留相邻文件。可从 [可执行宿主样例](../../test/test_switch_bridge.py) 开始。提供自有的截图、文字框、教师、权限与输入回调。没有全局键盘鼠标钩子。

```python
# Run with tools/cue-choice on the Python import path.
from reflexloop_switch import SwitchSession

async def set_many(host, requests):
    async with SwitchSession(
        authority=host.authority, visit=host.visit, capture=host.capture,
        recognize=host.recognize, read_state=host.read_state,
        permit=host.permit, act=host.act, exclusive_reversible=True,
    ) as session:
        for text, on in requests:
            result = await session.set(text, on, allow_local=True)
            yield result
            if result["status"] not in ("changed", "already"):
                break
```

真实连续任务需把上下文保持在循环外。同步的 authority 和 visit 描述授权代际与访问序号。capture 返回 PNG 字节和版本，recognize 返回 width、height、lines，read_state 只接收 PNG 和标签。permit 核对全量候选及允许的点位。act 必须先检查当前状态与授权，再同步调用 commit() 一次，紧接着派发输入，返回新图和版本。提交不确定时不要重复动作。

## English

A slow observer reads a requested switch twice, before and after a reversible action. Two verified inverse changes teach the indicator. A change on a different switch checks the prediction before local execution is enabled. A fresh layout gets a new binding. The agent supplies a fresh goal on every request. The optional peer mode learns from changes on two distinct switches and requires a third switch for confirmation.

Run the three installation and launch commands above from the source root. Choose **English** and follow the eleven guided requests or use free play. The offline demo uses native checkbox state as its test double, including peer learning. It does not call an online model. `practice.cjs --save NEW_FOLDER` runs headlessly and saves every request. The offline Watch replay is an independent recorded example.

For integration, follow the Playwright example above. Supply an exclusive, reversible surface, a synchronous scope with a unique account generation, monotonic visit and revision plus a complete label list, and a screenshot reader. Only a trusted owner may change the visit. The marked-button reader needs aligned rows with a contrasting horizontal strip during learning. A native checkbox with an external label can learn without the strip. Prefer direct native state where it is available. Do not use this on live accounts or irreversible controls.

The observer receives a full PNG and a label. Return an observed Boolean or stop. Handle each result before requesting another action. Handoff returns control upstream. Inspect or pending host I/O requires an independent state check and a new session. Never replay a blocked request. Python callers keep one SwitchSession open across requests and must guard the final dispatch synchronously. The adapter does not install an input hook or guarantee an atomic browser transaction.

## Offline checks

```sh
node --test --test-concurrency=1 tools/cue-choice/test/attach-playwright.test.cjs tools/cue-choice/test/playground.test.cjs
python3 -IB tools/cue-choice/test/test_switch_bridge.py -v
```

License · MITNC-1.0
