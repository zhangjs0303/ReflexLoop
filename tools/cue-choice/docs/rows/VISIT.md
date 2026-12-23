# 面板先到，任务后到 / Observe a panel before a request arrives

[English](#english) · [Python 读表接入 / Python ScreenSource](PYTHON-SCREEN-ROWS.md) · [双屏读取 / Two views](SCREEN-ROWS.md) · [开关操作 / Switch pilot](../switches/MUSCLE.md)

适用于这样的预览工具。目标面板已经显示，另一个进程还在生成任务。宿主可以利用这段空闲时间观察新面板。任务到达后，系统用新截图核对之前的观察，符合条件才补足剩余的稳定检查。若任务和面板一起出现，直接使用 [并行读取](SCREEN-ROWS.md#parallel) 即可。

## 复现

在 macOS 上从仓库根目录执行，依赖与双屏演示相同。两个命令都让 B、C 面板出现后 **模拟等待 350 毫秒**，再交付任务。等待长度由你指定，默认 0。模拟教师和本地 OCR 在隔离 Chromium 中工作，未调用在线模型。

```sh
node tools/cue-choice/row-practice.cjs --parallel --arrival-ms 350
node tools/cue-choice/row-practice.cjs --observe --arrival-ms 350
node tools/cue-choice/row-practice.cjs --observe --trace
```

`--arrival-ms` 的范围为 0–2000。只在 B、C 首次显示时模拟间隔。不要为了预读而在真实工作流里加等待。第三条命令测试立即到达，打印完整 JSON。在同一个事件循环中立刻交接时不需要额外截图。

- `wall` 是任务提交后到返回的时间。若提前观察时有未完成的截图或 OCR，等待它们收尾也计时。
- `total` 从示例的目标页与来源表准备好开始，包含模拟间隔和整次请求。两种方式必须用相同的到达间隔。建页、切换、绘制和评分在此范围外。
- `prior` 和 `live` 分别是采用的历史帧数与请求到达后的稳定检查采样数。还会有授权及验证用的其他截图。
- JSON 中 `leadIn.samples` 是全部提前采集数，`watch.earlierSamples` 是实际采用数。更早的帧可能过期。`leadIn.captureMs` 包含提前截图和核对，`layoutMs` 是提前定位的时间。这两项都在总时间内，不要重复相加。

## 接入

在 [createScreenRows](SCREEN-ROWS.md) 实例上调用。实例需要独占授权的预览面板和可信的访问序号。宿主在确认换到新面板时递增 visit，每次任务变化独立递增 revision。调用方不能传入自己的帧或时间戳。以下假定 `rows` 已连接支持本地截图 OCR 的目标 pilot，并启用 `parallelViews: true`。

```js
// After trusted navigation to a new reversible panel
const observation = rows.beginVisit({readLayout: true});
let instruction;
try {
  instruction = await owner.nextInstruction();
} catch (err) {
  await rows.cancelVisit();
  throw err;
}

if (instruction === undefined) {
  await rows.cancelVisit();
} else {
  const result = await rows.run({instruction, on: true, allowLocal: true,
    reuseChoice: true, dispatchWithinMs: 15000, timeoutMs: 30000});
  const stats = await observation;
  console.log(result.status, stats.samples, result.wallMs, result.leadIn?.totalMs);
  // Handle handoff / inspect / pendingHost before making any new request.
}
```

不要等 `observation` 完成才交付任务。`beginVisit()` 只观察目标页，不读取来源表，不发出输入，不询问教师，不更新训练样本。默认最多 12 帧、3 秒，可设置 `maxFrames` 为 1–24、`timeoutMs` 为 1–10000。未提交任务时需先 `await rows.cancelVisit()` 再关闭或重开。取消结果如果含 inspect 或 pendingHost，应停止复用并检查。

`readLayout` 默认关闭。开启后只在已有开关经验、已连续看到两帧完全一致的陌生布局时，允许本机识字器提前提出候选。不要连接会外发截图的回调。候选只对当前访问有效，不产生授权。当前面板出现干扰、正在复核跨进程记忆或已有单独的 prepare 时不应开启。一次只能观察一页。

## 怎样判断先前的帧有效

1. 使用控制器自己取得的截图时间、版本与完整 PNG 摘要。只允许同会话、同一次访问、相同版本和相同图像。凭证限下一次调用，复制或重放会被拒绝。
2. 相邻观察间隔超过 250 毫秒时，丢弃间隔前的采样和临时定位。任务到达后至少还要一张现场截图。稳定序列仍需至少四帧并覆盖至少 300 毫秒。期间出现变化会交还代理。
3. 操作前仍检查来源表、目标布局、任务版本和输入权限。一次性改动、账户变化、撤权、超时均不应自动重试。已派发但结果未知或仍有 I/O 的操作需要独立检查。截图无法排除两次采样之间的瞬间变化，宿主仍须保证最后一段输入独占。

## English

Use this only when the destination is already available before the instruction. Call `rows.beginVisit()` after trusted navigation, submit the next request as soon as it arrives and await the observation statistics afterwards. If no request arrives, await `rows.cancelVisit()` before closing. The default observation is limited to 12 screenshots or 3 seconds. The explicit `readLayout: true` option requires parallel views and an independent local destination OCR callback. It may propose geometry after the second identical frame on a new layout. No source table, decision, training or input grant is involved.

The pilot records actual acquisition times and full frame digests. It binds evidence to one visit, owner, frame version and request. A gap over 250 ms invalidates earlier samples and provisional geometry. A live frame is always required. The stability check still requires at least four frames spanning at least 300 ms. A changed frame, stale visit or revoked permission stops dispatch. Keep the two authorized views exclusive and advance their generations on change. Independently inspect outstanding I/O or uncertain input effects.

Compare the first two commands above with the same explicit simulated arrival delay on B and C. The default is zero. Append `--trace` for JSON. `wallMs` measures request-to-return including any unfinished pre-read. `fromVisibleMs` includes the wait before submission, beginning after both demo pages are ready. There is no online teacher. Do not insert sleeps in production to simulate gains. Extra captures and OCR consume resources even when no request arrives.

License · MITNC-1.0
