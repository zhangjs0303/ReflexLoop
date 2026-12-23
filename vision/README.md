# ReflexLoop Vision 2.0.1

这是独立 Vision 包。旁观接口位于主包 `reflexloop-cu/motor` 和 Python `reflexloop-cu[motor]` 中。

给已有的视觉代理接一个本地操作记忆。首次遇到陌生画面，调用原代理选一次，再单独核验。相同规律在变化的画面上经受验证后，可以跳过部分决策和复核调用。程序保留可撤销选择的经验，不改模型权重。它不能自己判断任意桌面动作有何业务后果。

主分支额外提供一项可选功能。独占可撤销页面内，若应用能保证一块区域纯粹是装饰，可给 `createPixelPage` 同时传入同步的 `authority` 和 `cosmetic: {x,y,width,height}`。在第一次截图前，保持同一权限与授权版本，调用一次 `await host.calibrate({signal})`。最多采集 48 帧，需要两遍完整循环。未通过就停止，重新检查授权。校准和所有画面只在本次连接有效。

矩形最多占画面的八分之一。所有文字、提示、点击区域和验收证据都必须在它之外。底层接口只知道点击的点，宿主须核实完整控件范围。仅将已见过的整套装饰图案还原为第一帧的样子。传给代理和学习器的都是还原后的 PNG。点击前仍需复查授权、像素和会话，点击后必须获得新版本。与 `recurringPaint` 互斥。其他依赖原图字节的读取器可能拒绝还原图。可在完整仓库的 `tools/cue-choice/docs/screens/MOTION.md` 查看接入示例及边界。

要求 Node 20 或更新版本，运行时只使用内置模块。从仓库获取源码后，在你的 Node 项目中安装 vision 目录。

~~~sh
git clone https://github.com/zhangjs0303/ReflexLoop.git
npm install --offline --ignore-scripts --no-audit --no-fund ./ReflexLoop/vision
~~~

也可直接在仓库的 vision 目录执行 `node demo-router.cjs replay.html`，离线查看同一画面下两种指令的选择。演示和测试仅在仓库提供。要分发精简包，在 vision 中执行 `npm pack --offline`，再把生成的文件放到使用方的项目目录安装。

~~~sh
npm install --offline --no-audit --no-fund --ignore-scripts ./reflexloop-vision-2.0.1.tgz
~~~

## 1.4　用现有控件核对单选结果

如果任务要求“选中与某处可见文字完全相同的一行”，可以声明参考位置。网页无需提供判题函数，也无需把正确答案交给模型。先由模型或本地记忆独立提出候选，再用声明的条件检查该候选。已知固定规则的简单任务也可以直接用普通浏览器脚本完成。这里保留独立决策与核验，供已有视觉代理逐步复用。

下面的例子假设已有独占的 Playwright Chromium 页面。`#source` 是唯一的可见参考字段，`main > label` 必须覆盖整个可撤销的单选组。仅限已获准外发的截图。任务、权限边界、每一屏的授权与冻结由接入方负责，示例不提供恒真的授权回调。

~~~js
const {createPixelPage, createWebSelection, createSelectionRouter,
  createTargetHarness} = require('reflexloop-vision')

function connect({page, authorize, authority}) {
  const teacher = createTargetHarness({allowScreenshots: true})
  const goal = 'Select the option matching the visible source field.'
  const host = createPixelPage({
    page, context: 'preview', reversibleSurface: true, authorize, authority
  })
  let readSelection
  try {
    readSelection = createWebSelection({
      page, selector: 'main > label', reference: '#source'
    })
    const router = createSelectionRouter({
      host, readSelection, referenceGoal: goal, decide: teacher.decide, measure: true
    })
    return {
      run: (allowLocal = false) => router.run({
        scope: 'list-preview', goal, allowLocal, timeoutMs: 120000
      }),
      counts: router.counts,
      close() { readSelection.close(); host.close() }
    }
  } catch (e) {
    readSelection?.close()
    host.close()
    throw e
  }
}
~~~

同一轮任务复用一个连接。先用 `await client.run(false)` 让代理操作并旁观学习。授权本地接管后，下一屏可使用 `await client.run(true)`。每次只处理一个已经稳定的新画面。每屏以未选中开始，不跨页自动推进。结束后等在途动作收尾再调用 `client.close()`。异常或拒绝时停下检查，不自动补点。

- `authorize({page,signal})` 返回当前有效的非空字符串。接入方须冻结同一授权下的画面和交互，任何会影响权限或含义的变化都须更新代次。可选的同步 `authority()` 区分不同用户或权限边界。无法保证独占时不要接入。
- `referenceGoal` 是精确匹配的任务说明。该目标只允许选中可见参考文字对应的唯一行。提示冲突、同名、身份改变、已有选择、多选或额外画面变化，都不能用模型投票消除。这个声明本身是否符合实际任务，需由调用方保证。
- 其他目标须另有依据。可传 `checkOutcome(view)` 作独立验收，声明参考时此检查也必须通过。若没有此回调且当前目标没有声明参考，可显式传 `verify: teacher.verify`。此时模型只看到后图和目标，严格返回 true 才放行。额外调用计入 reviews。无验收途径时不发送输入。
- 读取器支持完整的标准 radio 组、显式 ARIA radiogroup 和单选 listbox。复核前后须使用同一个读取器。ARIA 控件须直接完整挂载并声明每项选择状态。仅嵌在标签内的原生 radio 可以提供小范围边缘变化证据。Canvas、虚拟滚动、跨帧页面和只靠颜色标注选中的控件应使用原代理。
- `selection.status` 是结构核对结果。必须以 `turn.status === 'selected'` 且无在途输入作为最终完成条件。视觉学习仍有自己的约束，只改变一个圆点且没有可识别行高亮时，可以验证教师动作，但不保证能学成局部规则。

其他宿主可以提供自己的 `readSelection({png,version,width,height},{signal})`。每次只返回普通数据对象 `{group,rows,selected,indicators?,reference?}`。group 是绑定到应用、控件实例和授权的非空稳定字符串，rows 是完整的文字矩形数组，selected 是零起始下标或 −1。indicators 仅包含与各行一一对应的原生单选指示框或 null。若宿主无法证明指示框真实可见，请省略。勿用行号或名称代替控件身份。无需使用像素例外时，可完全省略该字段。

## 1.3　让教师只说要选哪一项

在宿主独占、可以撤销且能够独立验收的文字列表中，先把教师决策与鼠标定位分开。当前目标和当前 PNG 发给教师。控件清单只在本地使用。一个全新的选项也可以通过完整文字定位。接管后，学习器照常从截图预测落点，必须再次通过当前控件清单，不能把失误坐标吸附到附近。

以下接入片段需要已经登录的 macOS DeepSeek Harness、由应用控制的 Playwright Chromium 页面和独立判定函数。调用决定时会把当屏图片与目标发给模型，可能产生费用。浏览器选择器应覆盖全部已授权的可撤销候选控件，不给正确答案。应用必须阻止其他输入，冻结页面直至点击完成，有权限或内容变化时更换版本。切勿将提交、付款或删除放进此集合。

~~~js
const {createPixelPage, createTargetRouter, createTargetHarness,
       createWebTargets} = require('reflexloop-vision')

function connect({page, authorize, authority, checkOutcome, direct = false}) {
  const host = createPixelPage({page, context: 'preview',
    reversibleSurface: true, authorize, authority})
  const teacher = createTargetHarness({allowScreenshots: true})
  const router = createTargetRouter({
    host, direct, measure: true, decide: teacher.decide, checkOutcome,
    readTargets: createWebTargets({page, selector: 'main > label'}),
    ...(direct ? {} : {listShadowMatches: 2})
  })
  return {host, router}
}
~~~

每个会话复用一个路由器。先运行 `await router.run({scope, goal, allowLocal: false, timeoutMs: 120000})` 观察。宿主愿意允许复用时给下一版新图传 `allowLocal: true`。直通组必须始终传 false，并在独立重置的会话创建 `direct: true` 的路由器。停止后保持独占，等在途调用结束，检查现场再清空记忆，关闭页面前释放 `host.close()`。

- `decide({png,width,height,goal}, {signal})` 只接受返回 `{op:'select',text:'完整标签'}` 或 `{op:'stop'}`。文字需逐字相同，不能模糊匹配、缩写或猜测序号。可换用自己的看图代理。
- `readTargets({png,width,height,version}, {signal})` 读取这一版的所有可选项，返回 1–128 个普通对象 `{text,x,y,width,height}`。原点在左上，单位为截图像素。文字不超过 256 个 UTF-16 单元，框不可重叠或越界。拒绝重复及兼容归一化后冲突的标签。遇到新节点、遮挡、多行或不能确认的选项应让读取失败。宿主必须在输入时再次校验当前图与权限。
- `checkOutcome({before,after,goal,action,target,signal})` 必须确认实际界面达到了任务目标并严格返回 true。只读回选择了刚才点击的项无法证明业务正确。失败后不能盲目再点。可逆且有强独立验收时可将 `listShadowMatches` 从默认 2 设为 1。这个选项只缩短列表的独立预测核对次数，不改变唯一解释、变值和变位条件。
- `turn.grounding` 记录定位状态。matched 表示有匹配框，unmatched-text 表示无同名项，invalid-inventory 表示清单存在歧义或格式错误，targets-unavailable 表示读取失败，point-not-authorized 表示本地落点不在授权框。未进入定位时可能为空。测量开启后，定位时间已计入本步耗时及 otherMs。它不等于点击成功。最终结果看 status、acceptedOutcome 和实际界面。
- 浏览器内置读取器支持 Chromium 顶层静态纯文字按钮、关联单选或复选框的 label，以及有限的角色控件。宿主也可提供自己的 AppKit 或 AX 读取器。无法直接取得控件文字时，`createOCRTargets({regions, recognize, minConfidence:0.9})` 可以在可信矩形中匹配本地 OCR 的单行文字。regions 与 readTargets 入参相同，返回不含 text 的授权矩形。recognize(png,{signal}) 返回 {width,height,lines}，每行含 text、confidence 和四个边框字段。OCR 不能授予点击权限，多个来源矛盾时停手。


## 给点击和复核留不同的时间

假设应用只接受前 250 毫秒内发起的预览选择，允许多等一会儿核对结果。用同一个 router 处理后续任务。示例里的数字是应用设定的预算，实际耗时要在你的宿主上测量。

~~~js
const {createVisionRouter} = require('reflexloop-vision')

function attachTimed(host, vision) {
  const router = createVisionRouter({host, vision, review:'agent', measure:true})
  return router
}

async function selectPreview(router, scope, goal, signal) {
  return router.run({scope, goal, signal, allowLocal:true,
    dispatchWithinMs:250, timeoutMs:60000})
}
~~~

- 只有 `createVisionRouter` 支持此选项，原代理与本地选择都适用。每项时限均为 1–1800000 的整数毫秒。省略 `dispatchWithinMs` 保留原行为。开始一次 `run` 就开始计时，截图、判断和宿主最后一次权限检查都算在内。
- `router.follow({scope, next, maxSteps, dispatchWithinMs, timeoutMs})` 在每次 `next` 返回且通知通过检查后，才为这一步重新计时。等待通知的 `waitMs` 和之前的复核只占用整队的 `timeoutMs`。这无法测出画面从出现到通知送达的延迟。
- 输入许可必须在截止时刻**之前**取得。总时限更早或两者同时截止时，总时限优先。及时取得许可后，结果回读和独立复核仍受总时限约束。按时发起操作不会免掉复核。

### 宿主如何拦住过期的输入

`createPixelPage` 已内置这项检查。自定义宿主只有在能遵守以下约定时才能声明 `guardedInput:true`，否则带时限的调用会在截图前被拒绝。下面的 `app` 表示应用提供的独占输入接口，须从最后一次检查到输入发出一直锁定目标与权限。

~~~js
function guardedHost(app) {
  return {
    context:app.context, reversibleSurface:true, guardedInput:true,
    get sessionKey() { return app.sessionKey },
    capture:({signal}) => app.capture({signal}),
    async act(pinned, action, {signal, commit}) {
      await app.assertCurrentAndAllowed(pinned, action, signal)
      signal.throwIfAborted()
      if (commit !== undefined && commit() !== true) throw Error('no permission')
      return app.dispatchAndReadBack(action, signal)
    }
  }
}
~~~

`app.assertCurrentAndAllowed` 失败须抛错。成功后同步调用一次 `commit()`，只在返回严格的 `true` 时立即发出输入。`app.dispatchAndReadBack` 必须同步发起输入，随后可异步返回新的 `{png,version}`。中间不得等待、排队或另作决策。过期、取消、修改原图或重复使用许可都会使检查失败。不能捕获错误后继续点击。SDK 无法阻止一个绕开检查直接操作鼠标的宿主。

### 如何读记录和恢复

开启时限后，单步结果和 `follow` 的每条 `steps` 都含 `dispatch`。其中 `limitMs` 是申请的时限，`committedMs` 是本步开始到最终放行的毫秒数，未放行时为 `null`。即使关闭 `measure` 也能读到它。开启计时时，`timing.dispatchMs` 标记更早的宿主操作阶段入口。两者都是相对于步骤起点的时间，均已包含在 `elapsedMs` 内。进入输入流程的 `attempted:true` 和获准的 `committedMs` 都不能证明系统实际收到了点击。

输入时限先到且尚未放行时，返回 `handoff` 和 `dispatch-expired`，并记录 `dispatch.expired:true`。已经放行但总时限内未确认结果时，可能返回 `inspect` 和 `timeout`。两种情况下都停止队列，不把未确认的动作记为成功，也不自动补点。若 `pendingHost:true`，保持独占，等底层操作真正结束。核实实际界面后才调用 `router.forget()` 清空各目标的学习记录，再用新版本和新授权继续。重置不会撤回已发出的输入，也不会恢复旧版本的使用权。

## 应用没有现成的结果判断函数

如果现有代理能从操作后截图独立判断目标是否达成，可以让它保留每一次复核。运行 `node demo-reviewed.cjs` 可查看两条路径的实际脚本调用次数。以下是接到已有宿主的代码。host 提供独占、可撤销的截图和输入，vision 提供 decide 和 verify，具体签名见下文。

~~~js
const {createVisionRouter} = require('reflexloop-vision')

function attachReviewed(host, vision, direct = false) {
  const router = createVisionRouter({host, vision, review:'agent', direct, measure:true})
  return {
    async run(scope, goal, signal) {
      const turn = await router.run({scope, goal, allowLocal:!direct, signal})
      return {turn, counts:router.counts(), timing:router.timing()}
    },
    forget: () => router.forget()
  }
}
~~~

一个实例处理同一宿主后续的工作。只有 `turn.status === 'selected'` 且没有待处理输入时才能按应用流程继续。未授权本地选择的步骤传 `allowLocal:false`。复核失败时检查实际界面，禁止重新点击。若结果必须依赖截图外的信息，请补充独立的 checkOutcome 或退出。

| 接法 | 谁决定点击位置 | 谁核对结果 |
| --- | --- | --- |
| review:'agent', direct:true | 原代理 | 原代理 |
| review:'agent' | 证据充分时本地选择，否则原代理 | 始终由原代理复核 |
| 下方的本地核验接法 | 证据充分时本地选择，否则原代理 | 各自核验，另由应用统一检查结果 |

使用 review:'agent' 不传 verifyLocal。可选 checkOutcome 在代理复核通过后运行。代理的 verify 只接收本步目标和结果截图，使用单独的复核上下文。它也可能判断错误。两条路径都要计入复核耗时，minAgentMs 只比较首次决策时间。direct:true 要求每次禁止本地输入，且不接受学习参数。未明确启用代理复核时仍遵循本地核验配置。connectVision 和 openStoredVision 不接受此选项。

在仓库目录运行 `node demo-reviewed.cjs` 可见 12 次操作。两个脚本教师流程各复核 12 次，允许本地选择的流程少做 3 次决策。这个例子只核对调用计数。localCompleted 表示本地选择成功次数，保留代理复核时每次仍会调用模型。

## 多个目标共用一个视觉代理，应用自行核验

应用决定此刻要做什么，代理决定在屏幕上点哪里。例如今天按发件人选，下一条按收件人选。同一张图也会有不同的正确动作。请使用稳定的指令正文，区分大小写，业务数据留在画面内。不要把网页文字直接当成授权指令。

~~~js
const {createVisionRouter} = require('reflexloop-vision')

function attach({host, vision, app}) {
  const router = createVisionRouter({
    host, vision, capacity:2, minAgentMs:0, measure:true,
    shadowMatches:2, auditEvery:8,
    verifyLocal:({goal, before, after, action, signal}) =>
      app.selectionChanged({goal, before, after, action, signal}),
    checkOutcome:({goal, before, after, action, signal}) =>
      app.satisfiesGoal({goal, before, after, action, signal})
  })
  return router
}

async function handleOne(router, scope, goal, signal) {
  const result = await router.run({scope, goal, allowLocal:true, signal})
  return {result, memory:router.routing()}
}
~~~

以上 app 是应用需要实现的两个检查函数。前者核对点击后的可见变化，后者按当前任务独立判断选得对不对。两者都必须提供，成功返回 true。使用同一 router 处理后续工作。没有本地授权时省略 allowLocal，原代理仍会执行并提供经核验的示例。

- 新目标首次由原代理处理。上述本地核验模式下，决策和复核总耗时达到 minAgentMs 才保留第一次成功记录。默认门槛为 0 毫秒。待复用记录最多 8 份，前后截图合计上限 16 MiB。这个限制只适用于首次记录。
- 从第二次开始为目标单独学习。capacity 为 1–4，默认保留两个活跃目标。routing() 给出活跃数、等待数、保留字节和淘汰次数。promotions 表示开始学习的次数，是否已本地执行看每步 route。forget() 在输入结束后清空学习状态。多目标目前不落盘。
- 队列用 router.follow({scope,next,signal,maxSteps,timeoutMs})。next({signal}) 在结束时返回 null，有任务时返回 {goal,notice:{id,version,allowLocal}}。通用宿主负责把通知与实际任务绑定。下方的单目标 notice 不可直接用于多目标网页。

~~~js
const {createPixelPage} = require('reflexloop-vision')

function previewQueue(page, app, scope) {
  const host = createPixelPage({
    page, context:app.context, reversibleSurface:true,
    authority:()=>app.accountGeneration(),
    authorize:({signal})=>app.currentAuthorizedEpoch(signal)
  })
  async function next({signal}) {
    const item = await app.nextReady(signal)
    if (item === null) return null
    return host.task({scope, goal:item.goal, id:item.id,
      token:item.epoch, allowLocal:item.mayReuse})
  }
  return {host, next}
}
~~~

网页多目标队列用 host.task 将作用域、目标、任务编号、当前授权和本次复用权限绑定在一起。authority 同步返回账号与权限代次字符串，即使切回原账号也应更新。authorize 给出这次任务的在线授权标识。不能保证账号和画面在输入时仍有效，就不要授权。原生应用实现下方的 capture 和 act 即可，不要求有 DOM。

## 单目标接入

~~~js
const {connectVision} = require('reflexloop-vision')

async function handleQueue({host, goal, scope, vision, next, checkOutcome, verifyLocal, signal}) {
  const driver = connectVision({
    host, goal, vision, adaptive:true, measure:true, verifyLocal, checkOutcome
  })
  const result = await driver.follow({scope, next, signal, maxSteps:100, timeoutMs:600000})
  return {
    status:result.status, reason:result.reason, pending:result.pendingHost,
    selected:result.selected, local:result.localCompleted,
    elapsedMs:result.elapsedMs, activeMs:result.activeMs,
    rows:result.steps.map(turn=>turn.timing)
  }
}
~~~

宿主在处理队列期间保留一个独占的可撤销界面。应用给出新工作，按顺序调用 next，等当前步骤完成才读取下一条。授权只对这一项有效。一次 follow 只处理一个账号、应用上下文和目标。可用同一个 driver 继续处理同一上下文后续队列。

### 应用提供什么

- **host** 提供稳定的非空 context、可选的 sessionKey、reversibleSurface 为 true。只把没有发送、删除、支付或外部副作用的选择区域交给它。
- **host.capture({signal})** 返回 {png,version}。png 为 8 MiB 以内的 Buffer。每个新任务及其操作结果都要有新版本，不能给相同版本换内容。以当前图像左上角为原点，横向 x、纵向 y。
- **host.act(pinned,action,{signal})** 仅允许一次可撤销选择。宿主在输入锁内核对原画面、底层对象、版本、焦点与当前权限。只点当前允许的目标，并返回更新后的 {png,version}。状态不一致时拒绝，不能自行重试。
- **next({signal})** 从应用队列等待当前任务可用，返回 {id,version,allowLocal}。id 是本次队列内唯一的字符串，version 与 capture 对应，allowLocal 是本项是否允许本地操作的布尔值。即使两次任务外观相同也必须使用不同的 id 与版本。没有后续任务返回 null。不能在上一张结果核验前切屏，不能往通知里塞动作或正确答案。
- **verifyLocal({before,action,after,signal})** 在本地点击后检查可见效果。**checkOutcome({before,action,after,signal})** 在两条路径上独立检查业务要求。都只在确认成功时返回 true。若无法独立验证业务含义，不要对这一项开启本地权限。
- **vision.decide({goal,png,width,height},{signal})** 返回 {op:'click',x,y} 或 {op:'stop'}。**vision.verify({goal,after},{signal})** 独立判断操作后画面是否满足目标。模型看不到学习器的候选坐标和是否正在抽查。

状态 done 表示事件源明确结束。limit 表示已达步数上限，没有试读下一条。handoff、stopped 或 inspect 都应先检查实际状态。pendingHost 为真时还有底层操作未结束，不得重复输入或启动第二个驱动。总时限覆盖等待新任务和执行步骤。elapsedMs 从 follow 开始计时，包含等待，不含建立和关闭应用。activeMs 只累加每步用时。完整项目另计冷启动、重试、清理和超时后的收尾。

### 已有 Playwright 页面

只在宿主完全控制的可逆预览中使用，浏览器页面缩放和 deviceScaleFactor 设为 1。应用仍须保证画面就绪，授权有效且输入前不会被动画、弹窗、鼠标悬停或其它操作者换掉目标。无法冻结时请退出。Playwright 由宿主提供。

~~~js
const {createPixelPage} = require('reflexloop-vision')

function fromPreview(page, app) {
  const host = createPixelPage({
    page, context:app.context, reversibleSurface:true,
    authorize:({signal})=>app.currentAuthorizedEpoch(signal)
  })
  async function next({signal}) {
    const row = await app.nextReady(signal)
    if (row === null) return null
    return host.notice({id:row.id, token:row.epoch, allowLocal:row.mayReuse})
  }
  return {host, next}
}
~~~

app 表示你的宿主接口。epoch 是应用在每份新任务就绪时提供的字符串，须与实时授权函数返回值一致。notice 本身不截图，执行时会重新核对画面和权限。处理完成并确认所有待处理输入已结束后调用 host.close()。原生应用可直接使用上面的 capture 和 act 接口。

### 模型和运行模式

可用自己的 vision。macOS 已安装并登录 DeepSeek Harness 时，调用 checkHarness() 只检查本机 CLI 和隔离配置，不检查联网推理。仅在明确获准外发这些截图和目标的情况下才调用 createPixelHarness({allowScreenshots:true}) 生成 vision。实际 decide 和 verify 会各自启动独立模型会话，可能产生费用。包安装和导入时不启动模型。

- 用 direct:true 替换 adaptive:true，所有通知都给 allowLocal:false，原代理逐步处理，不构造学习器。
- 保留 adaptive:true，所有通知都给 allowLocal:false，程序只在旁观察核验过的动作。
- 允许某条通知使用 allowLocal:true 时，程序仍会在证据不足或到达抽检间隔时请原代理判断。

默认不写入磁盘。需要跨进程保存时，使用 await openStoredVision，显式提供 memory 对象，字段为 memoryDir、scope、policyId、retainScreens:true。目录必须为单用户独占的绝对路径，sessionKey 必填，版本必须为递增正整数。仅对允许保存完整画面的场景使用，普通网页哈希版本不符合该模式。正常退出调用 close()，不确定时调用 abort()。连接完全关闭后可用 clearStoredAgent(memoryDir) 清理。

许可证见 LICENSE。
