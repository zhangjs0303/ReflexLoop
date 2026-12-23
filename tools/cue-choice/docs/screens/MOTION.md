# 画面在动，怎么决定还能不能点？

[两次操作的原图回放](../../samples/motion.html) · [用自己的录像看变化](../../Motion-Reader.html) · [十轮提示与选项](../../samples/word-route.html)

在 GitHub 上点 **Download raw file**，把 HTML 下载到本机再打开。两个工具都可以断网使用。

## 先看一次真正换帧的点击

打开原图回放。第 1 次运行的第 8 轮，列表倒序，LEMON 从第二行移到第四行。决定点哪里以后、发出点击以前，左上角的绿块从左移到右。两个 18 × 18 的方块共改变了 648 个像素。其余像素完全相同。第三张图里的蓝色是浏览器选中的行，粉点是后来标出的实际鼠标落点。

| 记录 | 校准采集 | 点前最后两次截图恰好不同 | 教师 / 本地选择 | 通过结果检查 |
| --- | ---: | --- | --- | ---: |
| 首次接入 | 29 帧 | 第 8 轮 | 5 / 5 | 10 / 10 |
| 补上会话和时限检查后 | 37 帧 | 第 5、6 轮 | 5 / 5 | 10 / 10 |

动画按自己的 125 毫秒时钟切换，点击没有等待指定图案。合计只有三次直接检验了点前换帧。其余十七次取到了相同图案。重新运行会遇到不同的换帧时刻，甚至一次也遇不到。固定输入的回归测试另行检查了换帧能否通过，以及默认策略是否拒绝。

保存上述回放之后，离线示例在快速截屏时遇到过校准未完成。现在仅在示例的空闲校准期，每次截图之间至少等待 24 毫秒，让采集窗口有机会覆盖两圈动画。仍最多采 48 帧，要求完整观察两个循环。实际选择和点击不增加等待，线上接口没有变化。

这两次都是合成 Canvas、脚本教师、本机 Apple Vision 和实际 Chromium 鼠标输入。脚本教师读上屏的词，页面核验当前落点、鼠标事件、所选文字和高亮。每次运行都从空记忆开始。没有在线模型调用或实机速度测量。

## 用自己的素材找出变化来自哪里

打开 **本机动画预检**。点“加入干扰”，第 8 帧会跳到一个改变了状态的开关。再试一段界面保持不动的本机录像。先填起始秒再选文件，浏览器会按每秒十个时间点检查至多三秒。也能一次选择 5–48 张同尺寸、按文件名数字排序的不透明 PNG。可点帧号回看，清空后释放文件引用。画面只在本机处理。

绿色标记重复变化，粉色标记额外变化。若没学到循环，先看变化范围和第一处拒绝。视频压缩可能让整个背景看起来都在变，重复取样也可能漏掉跳动。原始 PNG 更适合逐像素复核。浏览器不能解码的录像可改用 PNG。这个页面没有截图、操纵窗口、录入授权或发送点击的功能。

## 可控页面怎样接入已有代理

只考虑能独占输入、可撤销、能自己核验结果的环境。宿主负责判断一块矩形是否纯装饰。它必须与所有控件、提示、焦点、任务状态和结果证据分离。倒计时、冷却、按钮高亮都可能反复出现，不能凭重复就把它们划入装饰区。

在 [文字接入](REGIONS.md) 的同一套宿主回调上加一个装饰区域。矩形坐标是本示例的独立装饰画布，其他应用需要自己确定。完整的可执行版本见 [word-route.cjs](../../word-route.cjs)。

```js
const {createCuePageRouter} = require('./page.cjs');
const router = createCuePageRouter({
  ...ownedPageOptions,
  cosmetic: {x: 14, y: 14, width: 76, height: 24}
});
try {
  const learned = await router.calibrate({signal: AbortSignal.timeout(15000)});
  for await (const request of requests) {
    const result = await router.run(request);
    if (result.status !== 'selected') break;
  }
  console.log(learned, router.motion());
} finally {
  // Wait for outstanding host work to settle before closing.
  await settleHostIO();
  router.close();
}
```

1. 创建连接时锁定文档与同步权限代号 `authority()`。切换账号或导航后需要新连接。校准时不操作页面，也不换授权版本。最多 48 张图，同一帧连续停留只计一次。要求 2 至 6 种不同画面，按相同顺序转两圈回到起点。
2. 变化像素都要落在获准的单个小矩形内。矩形最多占画面的八分之一，变化像素不得超过 65,536。每张新图只接受一套见过的完整图案。每个像素分别见过也可能组成从未见过的图案，此时拒绝。框内其余像素必须与校准首帧相同。
3. 通过检查后将变化像素还原至第一个图案，教师和本地学习器看到同一处理方式的图。点前对其余部分做精确比较。两次读取全部候选框，任一框碰到纯装饰区都拒绝。页面权限、语义版本、尺寸和输入时限也要有效。
4. 点击后要求新版本与独立的结果检查。只有收到并复查了正确结果才能继续学习。未确认就停下检查，不能推定操作没发生而自动重试。`motion()` 里 dispatched 记录尝试发出的次数，crossPhase 记录其中点前两帧采用不同图案的次数。是否成功以每轮结果为准。

`createPixelPage` 在底层只能拦截落入矩形内的点。完整控件范围由 `createCuePageRouter` 和 `readTargets` 共同核查。任意外部窗口如果无法保证授权到点击之间没有抢占，或无法对每项语义变化更新版本，就不符合这个执行条件。默认不启用该功能。已有 `recurringPaint` 仍要求落点前原图字节相同。

## 从仓库复核

在仓库根目录执行。回放生成需要 macOS、Apple Vision、Playwright 和本机 Chromium。预检页面的构建只用 Node。录像测试使用本机 FFmpeg 生成无损合成短片。

```sh
node tools/cue-choice/motion-reader.cjs
node tools/cue-choice/motion-proof.cjs new-run.html
node --test --test-concurrency=1 vision/test/{paint-probe,cosmetic-page}.test.cjs tools/cue-choice/test/{motion-reader,cosmetic-loop}.test.cjs
```

生成的单次回放包含本轮三张截图的像素，不保留图片元数据。仓库示例保留了两次记录，可以切换检查。测试逐轮独立重算两帧的像素差，并检查蓝色高亮与行号。
