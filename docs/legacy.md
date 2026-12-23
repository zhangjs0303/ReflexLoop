# 历史示例与旧接口 · Earlier examples and adapters

[回到 2.0 旁观器](../README.md) · [任务适配器索引](../tools/cue-choice/docs/README.md) · [原有安装与接口说明](../QUICKSTART.md)

这些材料保留了各版本当时的接口、前提和演示。命令从仓库根目录运行。早期工具可能执行操作、连接外部教师或要求预先提供控件。旧版计时数据不能用来估计 2.0 旁观器的速度。

Run commands from the repository root. Some earlier adapters can send input or contact a provider. Their results do not establish performance for the 2.0 observer.

<details>
<summary>桌面与表格 · Desktop and tables</summary>

## 原有的任务复用接口 / Existing task adapters

**让视觉代理从自己做过的操作里学会复用。** 同一张图，目标变了，落点也该变。Vision 让已有代理决定陌生任务，在反复核验过的步骤上尝试本地选择。应用仍掌管权限和结果检查。

**Learn from your agent’s verified actions.** Vision keeps separate memories for different goals on the same screen. Connect it to a reversible surface with your own screenshot, input and verification callbacks. No model fine-tuning or human demonstration is required.

## 先跑起来 / Quick start

从仓库根目录安装。Python 3.10+ 即可试跑，无需模型账号、截图权限或 Node。

Install from the checkout in a fresh environment. No credentials or live desktop access are needed.

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install .
reflexloop demo
reflexloop doctor
```

五张合成草稿中，脚本教师分别做了 **4、4、4、2、0** 次选择。最后一张由本地规则完成，宿主仍逐步批准、验收。次数仅描述这个示例，真实模型耗时另测。

**[安装、接口和故障排查 / Setup and API](../QUICKSTART.md)** · [Python example](../python/reflexloop/example.py) · [Node + Playwright example](../examples/draft.cjs)

Use `from reflexloop import DesktopPractice` after installation. For Node 20+ use the local `reflexloop-cu` tarball. The examples below use paths in the source checkout.

## 接入你的截图代理 / Bring your screenshot agent

让代理接收当前 PNG 和任务文字，返回完整按钮名或停止。先用 `python3 tools/cue-choice/check_desktop_agent.py` 在 Mac 上离线试跑。换序后的两张合成草稿共 28 步都由本地规则完成。任务允许任意开栏顺序。

Use a trusted Python callback or DeepSeek Harness. The bundled check uses an offline OCR script. No live model was timed.

[接入与复现 / Guide](../tools/cue-choice/docs/desktop/SCREENSHOT-TARGET.md) · [Python](../tools/cue-choice/reflexloop_pixel_harness.py) · [离线示例 / Demo](../tools/cue-choice/check_desktop_agent.py)

## 从第一张桌面单开始练习 / Start on desktop

在 Mac 上直接运行 `python3 tools/cue-choice/desktop_practice.py`。六张合成草稿每张 14 步，脚本教师请求依次为 **14、14、14、11、4、4**。每单操作结束后独立核对，通过才更新记忆。

Run on macOS with Swift, Python and Pillow. No browser required. The example uses a scripted teacher and private AppKit controls. Live provider speed is unmeasured.

[中英说明与接入 / Guide](../tools/cue-choice/docs/desktop/DESKTOP-PRACTICE.md) · [局部识别 / Receipt OCR](../tools/cue-choice/docs/workflows/INCREMENTAL-MENU.md) · [学习器 / Python](../tools/cue-choice/reflexloop_practice.py) · [离线示例 / Demo](../tools/cue-choice/desktop_practice.py)

## 在浏览器练习，换到 Mac 还能用吗？ / Chromium to AppKit

四张浏览器草稿练完后关闭 Chromium。两张新单换到离屏 Mac 原生控件，每单 14 次操作里，10 次使用本地规则。最高分不符合资格时跳过，两项合格分数并列时停止。桌面端不再学习。

Run `python3 tools/cue-choice/checklist_agent.py` on macOS. An offline scripted teacher handles the remaining branches. The private AppKit fixture exposes structured state and native controls. No system mouse input or live model timing.

[接入与复现 / Guide](../tools/cue-choice/docs/desktop/NATIVE-CHECKLIST.md) · [Python interface](../tools/cue-choice/reflexloop_checklist.py) · [AppKit host](../tools/cue-choice/macos/ChecklistPreview.swift)

**如果 Mac 端只给截图和版本号呢？** [逐帧操作与复现 / AppKit pixels](../tools/cue-choice/docs/desktop/PIXEL-CHECKLIST.md)。同一条选行规则在两张桌面单上分别点中第三行和第一行。桌面端用 Apple Vision 读图，按坐标点击，结束后再与原生状态核对。

Run `python3 tools/cue-choice/pixel_checklist_agent.py` with Pillow installed. The private target returns PNGs and revisions. Native state is released only after input is sealed. Offline scripted branches, no live speed claim.

[DeepSeek Harness 接入与零外发预检 / Pixel routing](../tools/cue-choice/docs/desktop/PIXEL-HARNESS.md) · `python3 tools/cue-choice/check_pixel_harness.py`。同一套截图、定位和验收接口支持全程问教师或仅在分支时询问。离线模拟请求从 14 次降到 4 次，真实推理速度待测。

## 顺序总变，能学会中间几步吗？ / Learn the stable middle

先核对物品还是地址，每单都可能不同。两项都核对后，代理能从已经验收的操作里发现稳定的三步，自己依次选路线、承运商和包装，遇到分支再交给教师。

Run `python3 tools/cue-choice/fragment_agent.py`. Both modes learn row selection. On each of the last two tickets, the same 15 browser actions require four scripted teacher requests instead of seven. The six-ticket total goes from 70 to 61. Live model speed remains unmeasured.

[中英接入与复现 / Guide](../tools/cue-choice/docs/workflows/FRAGMENTS.md) · [纯 Python 核心 / Standalone core](../tools/cue-choice/reflexloop_fragments.py) · [离线浏览器示例 / Demo](../tools/cue-choice/fragment_agent.py)

## 不知道哪列是评分，可以选对行吗？ / Act under uncertain field names

在 A 站学会“从可选行里找最高分”，关闭 A 站。新站有两个数字列，业务方只确认其中之一是评分。当两列都唯一选中同一行时，代理才申请勾选。改变一个数，让两列冲突或并列，代理就停下。每张表重新判断。

Run `python3 tools/cue-choice/agreement_agent.py`. A scripted agent practices on A. The adapter uses the page on B and C without a reference ticket. It acts only if every allowed interpretation gives the same unique row and the host authorizes it. Offline Chromium, no live model timing.

[使用与推导 / Guide and derivation](../tools/cue-choice/docs/workflows/ACTION-AGREEMENT.md) · [运行示例 / Demo](../tools/cue-choice/agreement_agent.py) · [三种结果 / Replay](../tools/cue-choice/samples/action-agreement.png)

**如果两列指向不同的行呢？** [只问影响动作的字段 / Ask about one field](../tools/cue-choice/docs/workflows/FIELD-ADVICE.md)。运行 `python3 tools/cue-choice/agreement_agent.py --clarify` 复现三张工单。一次只问列名，后续核准字段并按新数据重新选行。离线示例只使用词匹配，选用 DeepSeek 需另行启用和授权。

**关掉代理还会做吗？** [跨进程记忆 / Restart between tickets](../tools/cue-choice/docs/workflows/ROUTINE-RESTART.md)。运行 `python3 tools/cue-choice/restart_agent.py`，每张工单重新启动 Python、Node 和 Chromium。整单验收后才保存经验，每次重新申请权限。离线脚本演示，默认不保存。

## 换个网站，能沿用经验吗？ / Transfer across sites

[跨站接入说明 / Integration guide](../tools/cue-choice/docs/workflows/SITE-TRANSFER.md) · [离线示例 / Demo](../tools/cue-choice/transfer_agent.py) · [共享教师 / DeepSeek Harness](../tools/cue-choice/docs/workflows/DRAFT-TEACHER.md)

在 A 站练习同一种草稿流程。B 和 C 换了域名、路径和控件位置。首次进入时只根据当前页面重新选项，遇到并列或未经核准的表头变化就停下。运行 `python3 tools/cue-choice/transfer_agent.py` 查看逐单记录。

A scripted agent practices on one offline site. Reuse the verified choices on two independently approved layouts without new teacher input. This requires the same task and field semantics. Live model speed is unmeasured.

**表头换了语言怎么办？** 运行 `python3 tools/cue-choice/transfer_agent.py --renamed`。B 站第一单用两站同一张工单的可见数据找出字段对应关系，经宿主确认后，第二单关闭 A 站继续操作。[中英接入说明 / Match renamed columns](../tools/cue-choice/docs/workflows/COLUMN-ALIGNMENT.md)

![A scripted Playwright teacher chooses a qualifying row on A. On their first visit B and C locate the same fields in new columns and select their own highest eligible score locally.](../tools/cue-choice/samples/site-transfer.png)

</details>

<details>
<summary>跨面板与旧回放 · Panel transfer and replays</summary>

## 换个面板，还能直接操作吗？ / Switch transfer preview

[**本机试玩与接入**](../tools/cue-choice/docs/switches/MUSCLE.md) · [**Playwright**](../tools/cue-choice/docs/switches/MUSCLE.md#playwright) · [**Python**](../tools/cue-choice/docs/switches/MUSCLE.md#python) · [**截图定位 / OCR**](../tools/cue-choice/docs/switches/SCREENSHOT.md) · [**离线回放 / Replay**](../tools/cue-choice/samples/watch-panels.html)

在 A 面板学会辨认开关。换到 B，标签和位置全变，代理重新找目标。打开 Mail 后，遇到已经打开的 Push，代理保留原状。到了 C，突然弹出的提示会让自动操作停下来。

Learn an indicator on A. Find it again on B after the labels and layout change. Turn Mail on, then ask for Push. It is already on, so the agent skips the click. A new overlay on C pauses local input.

```sh
npm install --no-save --package-lock=false playwright@1.60.0
npx playwright install chromium
node tools/cue-choice/playground.cjs
```

离线演示使用模拟教师和隔离浏览器。只适用于授权、可撤销、同类指示器的独立开关。尚未验证真实模型下的截图定位提速。

This local demo uses a test reader in an isolated browser. Reuse is limited to authorized, reversible, independent switches with the same indicator semantics. Live-model speedups for screenshot localization remain unverified.

![Offline screenshot mode at step four. Mail was located on a new layout and clicked once. The native-state test reader made no observation on this step.](../tools/cue-choice/samples/switch-preview.png)

[重开后继续操作 / Reuse across two-view restarts](../tools/cue-choice/docs/rows/CHOICE-RESTART.md) · `python3 tools/cue-choice/row_practice.py --screen --restart`

[Python 双屏识别 / Table screenshot to switch](../tools/cue-choice/docs/rows/PYTHON-SCREEN-ROWS.md) · `python3 tools/cue-choice/row_practice.py --screen` · 独占画布逐像素复查 / Exclusive Canvas checks `--canvas-checks`

[Python 选行与操作 / Choose and act in Chromium](../tools/cue-choice/docs/rows/PYTHON-ROWS.md) · `python3 tools/cue-choice/row_practice.py`

[Python 换面板回放 / Apple Vision replay](../tools/cue-choice/docs/switches/PYTHON-SWITCH.md) · `python3 -B tools/cue-choice/test/switch_replay.py --early`

[Python 接入 DeepSeek Harness / Check the local image teacher](../tools/cue-choice/docs/drafts/PYTHON-HARNESS.md) · `python3 tools/cue-choice/reflexloop_draft.py --check-deepseek`

[Python 跨进程练习 / Restart Python between requests](../tools/cue-choice/docs/drafts/PYTHON-DRAFT.md#python-进程重启后接着练) · `python3 tools/cue-choice/draft_practice.py --restart`

[DeepSeek 跨页选页与选行 / Check the shared teacher](../tools/cue-choice/docs/workflows/DRAFT-TEACHER.md) · `python3 tools/cue-choice/check_draft_teacher.py`

[一个看图接口选页和选行 / One image callback](../tools/cue-choice/docs/workflows/POINTER-AGENT.md) · `python3 tools/cue-choice/pointer_agent.py`

[自动识别跨页入口和摘要 / Discover links and receipts](../tools/cue-choice/docs/workflows/DISCOVER-PAGES.md) · `python3 tools/cue-choice/journey_agent.py --opaque --discover`

[跨页处理与摘要核验 / Learn a routine across pages](../tools/cue-choice/docs/workflows/DRAFT-JOURNEY.md) · `python3 tools/cue-choice/journey_agent.py`

[多步草稿操作 / Learn step order and row choices](../tools/cue-choice/docs/workflows/DRAFT-ROUTINE.md) · `python3 tools/cue-choice/routine_agent.py --stepwise`

[跨工单复用 / Reuse across record URLs](../tools/cue-choice/docs/drafts/DRAFT-RECORDS.md) · `python3 tools/cue-choice/relative_agent.py --records`

[起点变了，目标也变 / Learn from the current selection](../tools/cue-choice/docs/workflows/RELATIVE-CHOICE.md) · `python3 tools/cue-choice/relative_agent.py --restart`

[单选组的切换与核验 / Learn radio selections](../tools/cue-choice/docs/drafts/DRAFT-RADIO.md) · `python3 tools/cue-choice/observe_agent.py --radio --restart`

[从已有代理的点击学习 / Learn from an existing agent’s clicks](../tools/cue-choice/docs/workflows/OBSERVE-AGENT.md) · `python3 tools/cue-choice/observe_agent.py --restart`

[接入已有 Python Playwright 代理 / Bring your own Python agent](../tools/cue-choice/docs/drafts/PYTHON-DRAFT.md) · `python3 tools/cue-choice/draft_practice.py`

[每单重启代理也能积累经验 / Remember choices across agent restarts](../tools/cue-choice/docs/drafts/DRAFT-RESTART.md) · `node tools/cue-choice/restart-practice.cjs`

[重开浏览器后继续练习 / Remember choices across browser restarts](../tools/cue-choice/docs/drafts/DRAFT-MEMORY.md) · `node tools/cue-choice/draft-practice.cjs --discover --reopen`

[只给表题，自动识别列 / Discover columns by caption](../tools/cue-choice/docs/drafts/DRAFT-DISCOVERY.md) · `node tools/cue-choice/draft-practice.cjs --discover`

[已有看图代理接入 / Connect a screenshot agent](../tools/cue-choice/docs/drafts/DRAFT-VISION.md) · `node tools/cue-choice/draft-practice.cjs --ocr`

[普通 HTML 草稿表格 / Native draft checkboxes](../tools/cue-choice/docs/drafts/DRAFT-TABLE.md) · `node tools/cue-choice/draft-practice.cjs`

[受控面板再次打开时 / Return to a verified panel](../tools/cue-choice/docs/rows/LOCKED-RETURNS.md) · `node tools/cue-choice/practice.cjs --locked-returns`

[**从一张表的截图操作另一屏 / Read a table and act on a second screen**](../tools/cue-choice/docs/rows/SCREEN-ROWS.md)

`node tools/cue-choice/row-practice.cjs --screen` 在 macOS 上从 Canvas 截图读取日期。第 6、7 次换成从未出现过的名称和日期。点击前重查来源，发现变化就停。

[边等画面稳定边识字 / Read both screens concurrently](../tools/cue-choice/docs/rows/SCREEN-ROWS.md#parallel) · `node tools/cue-choice/row-practice.cjs --parallel --trace`

[面板先到，任务后到 / Observe before a request](../tools/cue-choice/docs/rows/VISIT.md) · `node tools/cue-choice/row-practice.cjs --observe --trace`

The offline macOS preview reads the source table and the target labels from separate screenshots. The planner and the state reader are test doubles. A read-only PNG inspector is included.

[**最早到期的刚好都在第一行，换位置还会选吗？ / Learning which row to choose**](../tools/cue-choice/docs/rows/ROWS.md)

`node tools/cue-choice/row-practice.cjs` 在隔离浏览器里演示八个请求。上游提供日期表，代理示范选择。换到新布局后分别看谁选目标、谁操作开关。

The offline example separates two skills. The planner learns from a supplied table and verified choices. The switch reader learns from screen changes. A new instruction resets the choice rule.

[**重启后复用 / Reuse after restart**](../tools/cue-choice/docs/switches/MUSCLE.md#memory)

按需保留开关的两种图案。重启后重新定位和授权，等一次真实切换通过核验，再恢复本地操作。

Optionally retain the two indicator crops. A new session needs fresh locations, authorization and one reviewed change before it can act locally.

[**目标还没定，可以先看界面吗？ / Prepare while planning**](../tools/cue-choice/docs/switches/MUSCLE.md#prepare)

切换到新的授权面板后，可选用 `prepare()` 提前观察布局。正式请求仍需新截图和授权。命令行会分别记录准备与执行，便于核对总等待时间。

The optional `prepare()` call can overlap local observation with independent planning. It never clicks. A fresh request must recheck the screen and permissions.

[**一次调用，同时规划和观察 / Plan and observe together**](../tools/cue-choice/docs/switches/MUSCLE.md#planned)

`runPlanned` (Playwright) · `run_planned` (Python). The host can invalidate an outdated goal even when the screen has not changed. One dispatch deadline covers planning and observation.

## 更多示例 / More examples

[**没点过这一行，也能一次选对吗？**](../tools/cue-choice/samples/marked.html) · [怎样从已核对的操作里学](../tools/cue-choice/docs/switches/MARKED.md)

下载 HTML，依次看第 4、5、8 次请求。本地首次打开一行，重复要求时保持原样，出现新提示时停止。合成调音台使用脚本教师、本机 Apple Vision 和真实浏览器点击。

[**一行标签，两边的图形各是什么？**](../tools/cue-choice/docs/screens/NAMED-TARGETS.md#同一行有两种图形怎么办)

在 Mac 上用 `node tools/cue-choice/inspect.cjs --rows-only source.png focused.html` 读取整张图，单独导出重复布局。工具会在标签两侧分别标出小框和长条，供你核对。它不读取开关状态，也不会点击。

[**这一幕，和上次一样吗？**](../tools/replay/ReflexLoop-Watch.html) · [单窗口观察和复盘](../tools/replay/WATCH.md)

下载 HTML 在本机打开。先播放 30 秒合成示例，看第 12 幕为什么编号猜对了仍需重新核对。也可以手动选择单个窗口，框住需要观察的区域，照常操作。页面只在本地观察，不发出点击。结束后可导出不带画面的数字记录。

[**按钮换了位置，还记得选什么吗？**](../tools/cue-choice/samples/variants.html) · [使用条件和接入方法](../tools/cue-choice/docs/screens/VARIANTS.md)

下载 HTML 离线打开，比较第 9、10 轮。刚才的提示只差 16 个像素，当前菜单完全相同。两次本地选择都点到了各自从未使用过的位置。第 11 轮见到新提示，交回脚本教师，第 12 轮恢复。合成界面用真实 Apple Vision 识字和后台浏览器点击，未测在线模型速度。

[**又到结算页，还能再点吗？**](../tools/replay/ReflexLoop-Replay.html) · [示例和判断方法](../tools/replay/README.md) · [接到 Mac 代理](../tools/cue-choice/docs/screens/ANTICIPATE.md)

下载 HTML，在本地打开，点「看结算示例」。第 12 幕的入场券消耗从 0 变成 8，缩略图依然命中 03。观察器圈出变化，Mac 适配器在同一组稳定图上暂停了本地选择。可以用自己的录像检查，不上传、不代点。示例画面为原创合成，未测游戏实机速度。

[**一张图能看清哪些开关？**](../tools/cue-choice/samples/switch-one.html) · [Mac 本机检查 PNG](../tools/cue-choice/docs/screens/NAMED-TARGETS.md) · [接入 Harness 只读观察](../tools/cue-choice/docs/switches/SWITCH-READER.md)

在 Mac 上双击完整仓库中的 `tools/cue-choice/inspect.command`，选一张只含几行标签和开关的 PNG。工具在本机标出候选位置和滑块方向，不上传图片、不控制鼠标。另行接入 Harness 后，教师可报告当前状态，目标值与落点留在本机。新接口的离线测试使用模拟回复，尚未测量真实模型的准确率或速度。

[**再说一次「打开」，AI 还会点吗？**](../tools/cue-choice/samples/switch-demo.html) · [四张图核对状态](../tools/cue-choice/samples/switch-check.html) · [一次低分拒绝](../tools/cue-choice/samples/switch-low.html) · [接入说明](../tools/cue-choice/docs/switches/SWITCHES.md)

第 3 次打开角色语音。第 4 次收到相同请求，重新确认后没有再点。十个合成请求中，脚本教师操作三次，本地操作四次，另有两次状态已满足、一次同名拒绝。依赖已获授权且开关含义同向的可撤销面板。未测在线模型速度。下载原始 HTML 后可离线查看。

[**画面动了，还能点吗？**](../tools/cue-choice/samples/motion.html) · [本机检查短录像或 PNG](../tools/cue-choice/Motion-Reader.html) · [接入条件](../tools/cue-choice/docs/screens/MOTION.md)

在两次十轮的离线浏览器回放里，共三次在点击前遇上装饰换帧。打开第一份记录的第 8 轮，看左上角绿块移动和列表倒序后的实际落点。仅对宿主确认的纯装饰区启用。未知图案、额外的像素变化和过期授权都会拦住点击。下载原始 HTML 后可离线查看。

[**十轮实际点击回放**](../tools/cue-choice/samples/word-route.html) · [两张图之间](../tools/cue-choice/samples/compare.html) · [局部识字与接入方法](../tools/cue-choice/docs/screens/REGIONS.md)

第 7 和第 8 轮，同一个提示对应的目标从第二行移到第四行。第 10 轮出现新词，只对变动的一行重新识字。回放记录了离线 Canvas、Apple Vision、脚本教师和实际浏览器鼠标事件，没有在线模型提速结论。下载原始 HTML 后可在本机打开。

[**同样两幕，接下来会变吗？**](../tools/replay/ReflexLoop-Replay.html) · [暂停本地选择与 Mac 预读](../tools/cue-choice/docs/screens/ANTICIPATE.md) · 观察器可回看第一次出现不同结果的时刻。已有代理可选用逐轮暂停和本机 OCR 预读。功能已在隔离页面验证，实际提速待测。

[**Mac 读图与两屏文字定位**](../tools/cue-choice/docs/screens/NAMED-TARGETS.md) · [中文样例](../tools/cue-choice/samples/chinese.html) · [换行后拒判](../tools/cue-choice/samples/swapped.html) · 本机识别不上传图片。对比文字框与候选控件框。实际输入另需宿主授权。

[**两屏之间 · 交互回放**](../tools/cue-choice/Two-Screens.html) · [接入方式与代码](../tools/cue-choice/docs/screens/TWO-SCREENS.md) · 在相同的候选列表上，根据上一屏闪过的图案改选不同行。下载原始 HTML 即可查看后台 Chromium 的实际点击。合成页面与脚本教师，无在线模型速度结论。

[**Replay · 单文件录像观察器**](../tools/replay/ReflexLoop-Replay.html) · [打开方法与示例](../tools/replay/README.md) · 下载原始 HTML 后在本机打开。用重复的画面预测下一幕，保留猜错和停猜的位置。这个独立预览工具不上传录像，也不控制应用。

[Vision SDK 与接入示例](../vision/README.md) · [1.4 单选验收](../vision/RELEASE-1.4.md) · [1.3 文字定位](../vision/RELEASE-1.3.md) · [1.2 输入时限](../vision/RELEASE-1.2.md) · [1.1 复核](../vision/RELEASE-1.1.md) · [1.0 变更与迁移](../vision/RELEASE-1.0.md) · [可运行示例](../vision/demo-router.cjs)

</details>

<details>
<summary>Vision 路由器 · Vision routers</summary>

## 从标准控件确认选择 · Selection checks

用 `createWebSelection` 读取独占 Chromium 页面中完整的单选组。用 `createSelectionRouter` 核对同一组控件是否只选中了目标。若任务是匹配一段可见文字，可声明参考字段和对应目标。其他任务仍需独立验收或显式启用模型复核。仅用于可撤销的预览。

The agent proposes a choice before any reference check. A mismatch prevents the click. A changed group, wrong selection or unexpected visual change stops the turn. [Example and limits](../vision/README.md) · [Read-only macOS selection checks](../vision/SelectionAccessibility.swift)

## 模型说出选项，本地找到它 · Named targets

`createTargetRouter` 让视觉模型按当前截图返回要选的完整文字。只有当前授权列表中恰好一个选项完全匹配时，宿主才会点它的中心。熟练后，列表记忆仍按当前截图选位置，本地预测必须落在允许的控件里。两条路径都要独立验证结果。可撤销且有可靠验收的列表可以显式启用一次影子核验，默认仍需两次。

The agent receives the screenshot and goal. Target discovery stays on the host. `createWebTargets` reads approved controls on an exclusive Chromium surface. `createOCRTargets` can label already authorized regions. A [read-only Swift example](../vision/TargetAccessibility.swift) accepts caller-supplied accessibility handles. The host is responsible for current permissions, safe input and checking the task outcome. A matching label alone cannot attest to a task's correctness.

## 限制最后一次放行的时间 · Dispatch window

界面变化很快时，可以给 `router.run` 或 `router.follow` 设置 `dispatchWithinMs`。原代理和熟练路径都在真正发出输入前检查期限。已经按时发出的输入可在总时限内继续复核。该选项默认关闭，开启时需支持同步放行的宿主。

Set an optional per-step deadline for the host to authorize a click. A timely dispatch still needs a verified outcome. The deadline alone tells you neither when the OS processes the click nor whether the agent is faster. [Host integration](../vision/README.md)

## 两分钟试用 · Quick start

Node.js 20+。离线示例无需安装 npm 依赖、浏览器驱动或模型账号。克隆后运行以下命令。

```sh
git clone https://github.com/zhangjs0303/ReflexLoop.git
cd ReflexLoop/vision
node demo-router.cjs replay.html
node --test --test-concurrency=1 test/*.test.cjs
```

上述命令将测试文件依次运行，以限制同时启动的浏览器数量。涉及 Chromium 的用例需要已有的 Playwright 与浏览器，AX 用例需要 macOS 编译环境。离线回放本身不依赖这些组件。

打开新生成的 `replay.html`，在第六张图上切换两个目标。前五张由脚本演示。第六张本地直接选择，按上方图案选中第三行，按下方图案选中第一行。脚本只在操作后核对这两次结果。这个例子没有调用在线模型或测量提速。

Open `replay.html` to inspect both choices on the same image. The offline fixture uses a scripted teacher. Its checks do not establish a speedup with a live agent. The SDK can run on a native or browser host that controls an exclusive, reversible surface. The host must supply a trusted goal, input authorization and either an independent outcome check or a separate visual review of every click.

## 1.1 · 应用没有现成的判题器时

**复用点击决策，保留原代理复核。** 已有视觉代理提供 decide 和 verify 时，为 createVisionRouter 设置 `review:'agent'`。每次点击后，verify 都只得到目标和结果截图。如果目标无法从画面独立核对，应用需要另行验证业务状态。复核拒绝后停止输入，不自动重试。

Run `node demo-reviewed.cjs` in the vision directory to compare the same twelve steps. The direct path makes twelve decisions and twelve reviews. With reuse enabled, the script makes nine decisions and still reviews all twelve clicks. This counts scripted callbacks only. It makes no requests to an online model.

[逐步调用示例](../vision/demo-reviewed.cjs) · [离线计时查看器](../vision/report/timing.html)

在自己的应用里启用 `measure:true` 后，可将 follow 返回的每步 timing 保存到一个新文件。在本地浏览器打开 vision/report/timing.html，导入一份或两份记录，查看哪些选择保留了代理复核。运行 `node check-timing.cjs my-timing.json` 可在终端复查。只导出时间和计数，避免把截图或任务内容交给查看器。

```js
const rows = result.steps.map(turn => turn.timing)
require('node:fs').writeFileSync('my-timing.json', JSON.stringify(rows), {flag:'wx', mode:0o600})
```

</details>

<details>
<summary>Tiles、Sheet 和历史视频 · Demos and films</summary>

## 早期演示 · 0.x

[![AI 能越做越快吗？让它成为 Computer Use 熟练工](../media/cover.jpg)](../media/ReflexLoop-Club.mp4)

[60 秒影片](../media/ReflexLoop-Club.mp4) · [Tiles 04 连续操作原速录屏](../media/ReflexLoop-Tiles-v4.mp4) · [Shift · 128 BPM](../media/ReflexLoop-Shift-128.m4a)

下方影片和数字保留对应版本的原始记录。Tiles 与 Sheet 都能用合成数据离线试用。

| 试用 | 学什么 | 什么情况下停下 |
| --- | --- | --- |
| [Tiles 0.4.0](../tiles/README.md) | 从一次消除中保留图案的相对位置 | 本地连续复用时没有匹配，或者无法确认操作结果 |
| [Sheet 0.3.0](../sheet/README.md) | 从一次补格中学到分组、目标列和方向 | 同组内容冲突或遇到需要核对的例外 |

## Tiles · 换个位置，还会点吗？

需要 Node.js 20 或更新版本。独立练习台只在自己的合成棋盘上操作。

```sh
cd tiles
npm ci
npx playwright install chromium
npm run tiles:play
```

在 A 盘点两格示范一次有效交换。打开「下落时先移鼠标」，点「连续复用」。换到 B 或 C 时，已有招式和位置记忆冻结。想看一次完整的固定示范，可在 `tiles` 目录运行以下命令。请给每次导出选择一个尚不存在的目录。

```sh
node tests/tiles-aim.cjs --save-fixture ./my-aim-demo
```

打开生成的 `practice.html`，按左右键切换手数，按 2 看预停位置和下一手实际首格。示范用键盘重放 [已有示例](../tiles/examples/teach/assist-demo/replay.html) 的第一手 D6 → E6，随后本地完成十次交换。示范不调用模型。前十手的选格及操作前、首次消除、落稳三张图都会与已有记录逐项核对。

[识别图案](../tiles/src/tile-memory.cjs) · [位置记忆](../tiles/src/aim-memory.cjs) · [鼠标执行与截图核验](../tiles/examples/teach/tiles-surface.cjs)

## Sheet · 教一次，换张表继续

克隆仓库后，在浏览器打开 [sheet/sheet.html](../sheet/sheet.html)。先点「杭州」，再点正下方的空格。确认示范后选「下次导入自动补一次」，用内置样例换表。城市列会换位置，有冲突的订单会留给你检查。点「撤销上次」即可退回。

[操作说明和限制](../sheet/README.md) · [本地例外判断](../sheet/src/row-exceptions.js)

## What the film shows

- **00–15 s** · Earlier simulated form comparison. Ten submissions per arm, with different synthetic entries and one retry in the per-request arm. This clip did not benchmark Sheet 0.3.
- **15–30 s** · Earlier three-board comparison against per-move DeepSeek Harness image decisions. Each arm completed 30 exchanges. Total elapsed time including the first practice board was 343.74 s versus 59.75 s. The comparison used one paired run per layout, without advance pointer movement.
- **30–51 s** · Tiles 0.4 offline demonstration. During nine transitions the pointer ended nearer to the next target four times, farther twice and stayed put three times. This measures remaining straight-line distance. It provides no timing estimate for the new option.
- **51–60 s** · Mechanism, license and **#KeepAIResearchOpen**.

## Offline checks

For Vision, use the standalone Node checks above. For the two older demos, install the respective dependencies and Playwright Chromium before running `npm test` in each package. Run `npm run tiles:check-demo` inside `tiles` to verify the bundled synthetic example. Optional live Harness actions require a configured account and may incur charges.

The history of the working directory, personal sessions, credentials and raw desktop captures are excluded.

</details>

## License

ReflexLoop is distributed under the [MIT + NO CLAUDE License (MITNC-1.0)](../LICENSE). The [upstream license](https://github.com/the-shop/mitnc/blob/c60939f0d38bcd3368c16680de33d2cf96adb87a/LICENSE) excludes Anthropic, PBC and the other parties defined in its terms. Third-party dependencies retain their respective licenses.

**#KeepAIResearchOpen**
