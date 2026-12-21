# ReflexLoop Watch · 下一幕还会一样吗？

[下载单文件观察页](ReflexLoop-Watch.html)　·　[改用本地录像](README.md)　·　[复盘逻辑](watch-review.cjs)

适合给自绘应用做一次只读检查。比如连续完成几轮相同操作，想找出哪几处看似熟悉，实际上需要重新读提示。页面只读你选择的窗口，不依赖应用暴露控件。没有模型、键鼠控制和自动提交。

## 先看 30 秒合成示例

把 HTML 下载到本机，用桌面浏览器打开，点 **播放合成示例**。无需共享。看右侧大号编号和粉框。

| 示例时间 | 看到什么 | 应该怎样理解 |
| --- | --- | --- |
| 00:22.6 | 预测与实际都是 03，入场券消耗从 0 变成 8 | 编号猜对了，细节有变化。这次要重新核对。 |
| 00:28.6 | 又经过一轮，出现新的确认弹窗 | 这段已经暂停预测。工具仍然提示分岔，不把它算成一次猜错。 |

离线 Chromium 走完示例会得到 15 幕、14 次连续转场。其中 10 次未判断，4 次有可核对的预测。后者有 3 次画面相符，1 次需核对。示例只有合成图，计时采用示例时钟。这里没有执行操作，不能据此计算省下的时间。

## 在自己的窗口上用

1. 先隐藏账号、私信、聊天、通知等内容。打开桌面版 Chrome 或 Edge，让观察页与应用并排可见。点 **选择窗口**，在系统选择器里手动选应用窗口。不要选择观察页自己。
2. 看到预览后，在画面上拖动框选。保留同一区域内的按钮、数值和异常提示，尽量避开持续动画。点 **恢复整窗** 可以重新选择。框选只改变分析范围，浏览器在预览和观察期间都已收到整个窗口。
3. 点 **开始观察**。照常手动操作。相同编号代表缩略图相似，粉框只标明局部像素差异，不识别含义。遇到提醒先看实际窗口。框外变化、过快弹窗和低对比度细节都可能漏掉。
4. 点 **结束共享**，或在观察页按 Esc。视频轨道会释放，观察页清掉画面和本次图像记忆，显示转场复盘。要留数字记录就点 **导出数字记录**。再次开始、清空或关闭页面会丢弃页面上的记录，不会删除已经下载的文件。

浏览器需要用户主动选择来源，选项提示不能保证只列出窗口。工具检查实际返回的视频轨道，拒绝整屏、标签页、来源不明及多轨输入。参见 [MDN 的窗口选择说明](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getDisplayMedia) 和 [轨道设置](https://developer.mozilla.org/en-US/docs/Web/API/MediaStreamTrack/getSettings)。

观察页隐藏、窗口尺寸改变、视频轨道暂停或结束都会停止。单次上限为 5 分钟，从请求选择窗口算起。选择或等待第一帧超过 60 秒，或随后连续 12 秒没有新帧，也会停止。取消后系统选择器可能仍在，关闭即可，迟到的授权会直接释放。若系统不给画面、只给黑屏或不支持单窗口来源，请用 [本地录像回放](README.md) 或结束观察。不要把黑屏的重复编号当成可用结果。

## 如何读数字

- **有效采样**只取[新呈现的视频帧](https://developer.mozilla.org/en-US/docs/Web/API/HTMLVideoElement/requestVideoFrameCallback)，相邻采样至少间隔 80 毫秒。新帧仍可能是同一张静止图。帧流停顿时暂停显示旧判断。
- **稳定画面**按进入次数计数。128 × 72 的缩略图至少 4 个样本相似且跨度达到 300 毫秒才可能编号。采样间隔超过 250 毫秒或持续运动达到 2 秒会断开上下文。每次最多记住 64 种缩略图。
- **下一幕预测**在给定前两幕的情况下，需要过去至少两次到达同一个后继，且未出现其他后继。只有一幕历史时用单幕统计。另一路在 960 × 540 上逐次对照局部差异。出现提醒后，当前幕和随后两幕都暂停向外预测，断开上下文重新计数。
- **复盘**只核对连续转场。离开前没有预测或预测已被暂停的，归入未判断。离开时有预测，到达后编号不符或在该幕停留期间有提醒，归入需核对。其余归入相符。断开后的首幕和末尾尚未兑现的预测都没有对应转场。

导出 JSON 中的 `review` 是页面复盘，`totals.hits` 只统计粗编号命中，包含已被暂停的内部预测。二者口径不同。文件还包含相对时间、编号、局部差异位置和计数，不含图像、声音、窗口名或账号。记录仍可能透露操作节奏，请留在本机。

## 接到已有代理

已有代理若能提供同一帧的两种尺寸，可直接使用 [live-history.cjs](live-history.cjs)。按严格递增的整数毫秒传入不透明 RGBA 数组。只有在画面稳定、无阻断且有预测时，才有理由提前准备下一幕所需的识别资源。实际到达后仍须重新检查目标、操作权限和结果。这个观察器不发出许可，也不向教师发送数据。

```js
const {createLiveHistory} = require('./live-history.cjs');
const {reviewObservation} = require('./watch-review.cjs');
const history = createLiveHistory();
function onFrame(atMs, thumbnail128x72, preview960x540) {
  const row = history.observe({atMs, rgba: thumbnail128x72, detail: preview960x540});
  return row.status === 'stable' && !row.blocked ? row.next : null;
}
function finish() {
  const report = history.report();
  history.clear();
  return reviewObservation(report);
}
```

目标、窗口或裁剪范围变化时调用 `history.clear()`。仅帧流中断时调用 `history.gap()`。单个实例最多接收 6000 个样本，达到前应结束本次观察。

## 离线复现

在仓库根目录运行。构建目标须为新路径。浏览器测试需要 Playwright 和 Chromium，设置下方环境变量会在找不到依赖时失败，避免误把跳过当通过。

```sh
node tools/replay/build-watch.cjs ./my-watch.html
cmp ./my-watch.html tools/replay/ReflexLoop-Watch.html
REPLAY_VIEWER=1 node --test --test-concurrency=1 tools/replay/test/{build-watch,live-history,watch-review,window-source,window-viewer}.test.cjs
```

测试在浏览器里播放合成示例，另用本地绘制的视频流替换系统选择器，覆盖框选、分岔、拒绝整屏、迟到授权、停止清理与导出。测试没有请求真实桌面权限，也没有验证特定应用能否共享。
