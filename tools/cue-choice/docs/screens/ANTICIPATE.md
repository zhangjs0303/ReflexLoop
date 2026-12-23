# 下一幕出现之前，代理能先做什么？

同样的两幕已经三次进入导出页。第四次，代理可以提前在本机读一遍上次的导出页。等画面真正出现，若先弹出覆盖确认框，预读立即作废。下次再经过这两幕，已经知道有两条路，就把选择交还原代理。浏览器里可用 [Replay](../../../replay/ReflexLoop-Replay.html) 回看这段合成例子。下载原始 HTML 后在本机打开，先看第 12 幕，再看第 14 幕。

这里有两份相互独立的记忆。画面历史只预测会看到什么。操作记忆只从经过核对的选择学习应该选什么。即使预读成功，动作也必须重新决策，并由宿主重新检查当前可操作区域和实际结果。录像工具本身不接管应用。

## 在已有两屏代理上暂停一次本地选择

在 [两屏路由器](TWO-SCREENS.md) 的构造参数里加入可选同步函数 `pauseLocal({version,png})`。它在当前名单出现后、做决定之前运行。只有宿主能给出与当前帧绑定的依据时才接入。

- 返回 `true` 就为这一轮单独请原代理处理。这次操作不给原有习惯增加证据，也不挤掉原有记忆。下一轮重新检查。
- 返回 `false` 继续正常检查。只有宿主已允许、本地确实练熟且通过既有条件时，才能本地操作。直通对照不调用这个函数。
- 抛错、返回 Promise、修改图片或返回非布尔值会在输入前停止。代理主动停手或输入效果不明时，仍遵循原路由的交接和重置要求。只有成功完成的暂停轮次才可能自动恢复。

可以只使用此检查，不启用下面的 OCR。各系统可在连续画面上使用 [createBranchWatch](../../../replay/branch-watch.cjs)。它在同一对画面第一次出现不同后续时记录分岔。下次又见到该对，`peek()` 立即给出此前证据。

## 在 Mac 上选用本机预读

使用完整源码仓库，在 `tools/cue-choice/` 加载。沿用 [文字定位的宿主约定](NAMED-TARGETS.md)。每个独占会话建立一个实例。以下是宿主的接线示例，`owner` 表示你已具备的隔离环境、授权范围和独立验收函数。

```js
const {createAnticipatingMacTargets} = require('./mac.cjs');
const {createCuePageRouter} = require('./page.cjs');
const reader = createAnticipatingMacTargets({regions: owner.regions});
const router = createCuePageRouter({
  ...owner.pageOptions,
  pauseLocal: reader.pauseLocal,
  readTargets: reader.readTargets
});

// 按时间输入本机有权读取的截图，不传答案、行号或后续图片。
function onFrame({png, atMs, version}) {
  return reader.observe({png, atMs, version});
}
function onBreak() { reader.gap(); }
async function onClose() {
  // 先确认路由器不再执行宿主操作。
  router.close();
  await reader.close();
}
```

1. 由宿主持续提供同一来源、同一分辨率的截图，时间是严格递增的整数毫秒。版本为正整数，同一版本只接受完全相同的 PNG。画面变化要增加版本。断流调用 `gap()`，之后使用更高版本。更换应用、目标语义或采样方式时关闭并新建会话。
2. 默认按 128 × 72 网格中心取样。若已有同一帧的原生缩略图，可额外提供不透明的 `rgba` 字节，省去逐帧解码。两种方式在同一会话里应保持一致。小字、动画、远离取样点的小变化可能漏掉。完整 PNG 始终参与最终核对。
3. 页面宿主按原约定先取得提示，再由 `awaitChoice` 等待列表。返回前，观察器必须已确认当前稳定画面，且版本和图片与路由器拿到的当前屏完全相同。每屏至少四帧且跨度达到 300 毫秒。没有稳定画面、遇到过期版本或当前像素冲突时，不能继续输入。宿主在真正点击前仍须独占输入并重新捕获。
4. 第一次进入、断开后首次进入、预测失败、第一次发现分岔或再次到达已知分岔，都会暂停该轮本地选择。该检查不产生业务答案。若画面相同而隐藏状态变了，截图不足以防止误判。
5. 观察器只把已经看过的 PNG 交给后台 Apple Vision 进程。预读不等待未来图片。预测正确、完整 PNG 逐字节相同、结果已经就绪且未过期，才可供本次使用。当前范围授权通过后才会读取结果。过迟、猜错、只差一个像素都退回普通识别。新画面不允许退回旧坐标。第二次读取仍需重新授权。标题或按钮文字不足以证明操作正确。

## 如果缩略图没变，原图变了

在 [回放示例](../../../replay/README.md) 中，同一结算页的消耗从 0 变成 8，编号依然是 03。Mac 适配器对每个已稳定编号记住首张完整 PNG 的摘要。即使没有新转场，每次稳定采样也核对。内容或文件编码有变化都可能导致整段会话对这个编号停用本地选择。它不会自动忽略看起来像装饰的部分。

- `detailConflict` 表示本次编号有冲突。`detailPaused` 表示当前及此前最多两幕里出现过这类编号。此时 `pauseLocal` 返回 true，当前代理重新决策，已有预读不会交付。后续三幕都干净时，仍须通过原有的分岔、权限和输入检查。`gap()` 清除相邻关系，保留已知冲突。
- 如果预测目标或用来预测它的上下文已有冲突，适配器撤回预读。已排队但未启动的工作不会调用 OCR。若在工作开始后才发现变化，已花掉的计算时间无法追回。`stats().withdrawn` 统计撤回次数，`stats().detailConflicts` 统计有冲突的编号数。
- `observe` 只收同一来源的当前帧。真实宿主必须接上 `pauseLocal`，仅仅调用 `readTargets` 不能自动阻止操作。普通识字仍需当次授权。完整图完全相同也不能保证任务意图相同。

离线回归把 15 幕各自的稳定图按顺序交给 Mac 适配器。第 9 幕的预测命中且未被这一层暂停。第 12 幕同样命中，局部变化触发暂停。第 15 幕则出现了新弹窗，引发原有的分岔检查。这里测试的是实际回调返回值，未接入在线教师或游戏输入。

## 成本与核验

通用的 [createLocalPreparation](../../../replay/prepare-local.cjs) 接受可信、只在本机执行的纯预处理函数。函数自行将重计算移出主线程。一次只允许一个任务，未完成时跳过下一次机会。回调的 PNG 是临时副本，取消或返回后即清理。这个接口没有沙箱，不应接入发送请求、执行输入或读取未授权数据的回调。

- 默认只在内存中保留最近 30 秒的历史模板，预读有效期默认 5 秒，按帧时间和真实时间中先到期者计。编码模板和预读结果合计默认最多 16 MiB，单个结果最多 1 MiB。缩略图、运行中的工作内存和进程开销另计。Mac 适配器还会保留一份至多 8 MiB 的当前匹配图，最多 1 秒，第一遍读取时消费。普通同版本二次检查沿用原来 15 秒上限。使用完毕调用 `close()`。
- `reader.stats()` 中的 `preparation.started` 表示安排过的工作，`ready` 是已完成的准备，`used` 是与当前图匹配的准备。只有 `consumed` 才表示当前授权后实际取用了预读。前后台 OCR 的实际完成次数分别看 `foreground.completed` 与 `background.completed`。以上都不能代替动作验收。
- 当重复图像早已有可信的识别缓存时，直接缓存可能更省计算。预读也可能浪费 CPU。要判断是否值得开，需把截图、稳定等待、未用上的工作、回退和收尾一起计时。默认的 `createMacTargets` 没有启用预读。

在 macOS 上，安装 Node.js、Swift、Playwright 与 Chromium 后，在 `tools/cue-choice/` 运行以下离线检查。

```sh
node --test --test-concurrency=1 test/anticipate.test.cjs test/targets.test.cjs \
  ../replay/test/branch-watch.test.cjs ../replay/test/prepare-local.test.cjs
```

测试使用生成的 PNG、隔离网页、真实 Apple Vision 和固定答复。为了覆盖“已经准备好”分支，部分测试会主动等预读完成。它们证明接口可用，无法据此计算端到端加速倍数。

[MITNC-1.0](https://github.com/zhangjs0303/ReflexLoop/blob/main/LICENSE) · **#KeepAIResearchOpen**
