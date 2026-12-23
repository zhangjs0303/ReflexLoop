# 按钮换了位置，上一轮的经验还能用吗？

[十轮实际点击](../../samples/word-route.html) · [中文截图对照](../../samples/compare.html) · [本机比较入口](../../compare.command)

在 GitHub 打开 HTML 后点 **Download raw file**，用本机浏览器打开。两份回放都内嵌合成页面的截图。它们不连接服务，不控制桌面。

## 先看第 7 至 10 轮

先出现一个单词，下一屏才给五个选择。脚本教师用 Apple Vision 读上屏提示。视觉学习器只看两屏的像素和经过验收的点击。两边都先独立决定，再由同一个定位器读取当前选项，核实位置。宿主逐次检查真实鼠标事件、选中文字和高亮变化。

| 操作 | 发生了什么 | 可以检查什么 |
| --- | --- | --- |
| 第 6、7 轮 | 列表一样，提示从 PEACH 换为 LEMON | 本地分别选第 4 和第 2 行。当前列表本身不足以区分这两次任务 |
| 第 7、8 轮 | 提示相同，列表倒序 | 已见过的 LEMON 从第 2 行挪到第 4 行。旧位置没有被复用 |
| 第 8、9 轮 | 两张图相同，任务指令换了说法 | 按原文隔离的习惯重新请教师判断。同义改写也可能多花一次教师调用 |
| 第 10 轮 | 恢复原指令，第一行换成 PLUM | 本地选择新词，定位器只重读一行，其他四行复用 |

此次合成回归检查的十次选择中，五次由脚本教师完成，另五次由本地决定。定位器共处理五十个控件，六次实际识字，四十四次使用旧的局部识别结果。教师另有五次提示词 OCR。每次选择都重新请求两次控件范围。这个计数不能换算成速度倍数。全图识别可能一次读完五行，分区识别首次却要调用五次，还需要裁图、比较、重新授权和验证。

## 无控件树时，先比较两张图片

在 Mac 上保留完整仓库，双击 `compare.command`。先选变化前的 PNG，再选变化后的 PNG，指定一个尚不存在的 HTML 文件。工具不截取桌面。选图前裁去私人信息，生成的报告包含两张图的像素和识别文字，请存到本机私有目录。也可直接执行命令，不会弹出对话框。

```sh
node compare.cjs before.png after.png new-report.html
```

支持的文件格式同[单张图检查](NAMED-TARGETS.md)。实际图片只需要 Node.js 20 或更高版本、macOS、Swift 和 Apple Vision。两张图可以不同尺寸，文字需保持同一像素尺度。

1. 先在 A 中读字。每行向外保留四个像素。低分、重名、重叠、裁断、缺少留白或对比不足的内容不能用作定位依据。
2. [查找器](../../anchors.cjs) 只接触 A、A 的识别结果和 B 的像素。先在两图寻找高对比的一段，再按行核对完整区域及左右留白。必须两边都只出现一次，拒绝按旧位置或最近距离猜测。有限搜索最多计入 128 MiB 的候选扫描、16 MiB 的逐行比对和 8,192 个候选，超出时报告预算不足。
3. 定位结束后才单独读取 B。只有同一行文字精确一致、位置吻合、两边分数达到 0.90 且无重名才计为核对一致。独立读字使用同一种识别器，可能重复犯同一种错误。这里主动读了两次图，不用于测量节省。

这个入口可以在没有控件树的地方观察文字能否重现。它无法判断可点击范围、控件是否可用、操作是否可撤销，或相同文字在新上下文中是否仍然表示同一件事。例如两次出现“确认”，对应的交易内容可能已经改变。报告不会发送输入。

## 已有代理怎样复用局部文字

在只有单行文字、区域互不重叠、可以独立识别的授权列表上，可选择 [区域读取器](../../regions.cjs)。与上面的两图检查分开使用。代理仍看到整张新图，宿主必须提供当前页面允许操作的完整控件范围，检查结果并独占输入。不要将像素查找器的候选直接当成授权。

```js
const {createMacRegionTargets} = require('./regions.cjs');
const {createCuePageRouter} = require('./page.cjs');
const readTargets = createMacRegionTargets({
  regions: owner.regions, // 每次取当前屏的完整范围，不能传答案或行号提示
  ttlMs: 15000,
  maxBytes: 16 * 1024 * 1024
});
const router = createCuePageRouter({...owner.pageOptions, readTargets});
try {
  const result = await router.run({
    scope: owner.scope, goal: owner.goal, allowLocal: true
  });
  console.log(result.status, result.route, readTargets.stats());
} finally {
  // 一次会话中的多轮调用共用同一实例。关闭前先等宿主操作结束。
  await readTargets.close();
  router.close();
}
```

这里的 `owner` 代表已有宿主，接口和中断后的恢复方式见[两屏路由](TWO-SCREENS.md)。完整可运行的合成接入见 [word-route.cjs](../../word-route.cjs)。其他平台可以向 `createRegionTargets` 注入可信的本地 `recognize(png,{signal})`，每次输入一个独立区域，返回相对于该区域的宽高和文字行。每个区域只接受一条完整文字，文字框距边缘至少两个像素。回调没有沙箱，应仅处理有权读取的材料。

- **跨轮**。授权范围内的宽、高和全部 RGB 字节一致时，才使用上次的文字。位置根据当前范围重新计算。任一像素变化都会重新识别该项。新识别结果在整组验收后才写入记忆。
- **同一轮**。版本必须是递增的正整数，同一版本只允许再读一次。再次请求授权，要求整图与控件顺序和位置均未改变。即使变动只发生在控件之外，也要停下。原路由在提交输入前依然核对当前截图与权限。
- **范围与资源**。默认最多 128 个图块，缓存的 RGB 最多 16 MiB，另有临时解码和识别开销。默认记忆有效期 15 秒，命中不续期。新应用、不同权限域或识别器切换须另建实例。`clear()` 中断待处理读取并清空缓存，保留版本下限。`close()` 关闭会话。这种复用只针对可分离的文字，不能解决点击过程中持续运动的界面。

## 本地复现

在 `tools/cue-choice/` 运行。生成示例需要额外安装 Playwright 与 Chromium。目标文件必须尚不存在。这里只使用合成画面和离线进程，无在线大模型。

```sh
node compare.cjs --demo /tmp/rl-compare-new.html
node word-route.cjs /tmp/rl-route-new.html
node --test --test-concurrency=1 test/anchors.test.cjs test/compare.test.cjs test/regions*.test.cjs
```

[MITNC-1.0](https://github.com/zhangjs0303/ReflexLoop/blob/main/LICENSE) · **#KeepAIResearchOpen**
