# 同一句“打开”，第二次需要点吗？

如果还没有切换记录，先试 [单张截图识别](../../samples/switch-one.html)。[只读教师接口](SWITCH-READER.md) 说明如何区分“已经满足”和“无法判断”，以及何时才允许本地复用。

[十个请求的操作回放](../../samples/switch-demo.html) · [四张截图的核对结果](../../samples/switch-check.html) · [识字分数不足的例子](../../samples/switch-low.html)

在 GitHub 中点 **Download raw file**，把 HTML 下载后用浏览器打开。回放里的十个请求都是合成的。鼠标事件来自离线 Chromium，识字使用本机 Apple Vision，冷启动时的教师是脚本。没有访问真实账号或测量在线模型提速。

## 先看第 3 和第 4 次

第三次要求打开角色语音，教师点了一次，程序旁观。第四次请求一字不差，屏幕上却已经是打开状态。重复上一次的点击会把它关掉。本地重新读图、确认权限和当前状态，返回 `already`。

| 请求 | 实际操作 | 能检查什么 |
| --- | --- | --- |
| 1–2 | 教师打开再关闭背景音乐 | 两次请求各有独立验收，只有一个开关变化，最后回到原图 |
| 3 | 教师打开另一行的角色语音 | 本地先预测，随后核对教师落点、实际视觉效果与独立验收 |
| 4–5 | 跳过已经开启的语音，打开战斗振动 | 当前状态决定是否需要操作 |
| 6 | 背景音乐移到第三行，本地在第三行打开 | 旧坐标没有被当成命令 |
| 7–8 | 四行里出现新标签“消息提醒”，本地关闭一次，第二次保留现状 | 相同的外观对应关系可以用于新标签，前提是宿主确认所有开关语义同向 |
| 9–10 | 关闭位于第四行的角色语音，遇到两个同名开关时停止 | 拒绝歧义时没有鼠标事件，已有习惯被清掉 |

三次教师操作、四次本地操作、两次本地确认已满足、一次拒绝，合计七次实际点击。宿主核验前三次的业务结果，之后每一步由本地检查画面。测试程序另外保存和核对全部开关的真实状态、收到的事件和前后截图。前三次各有一次教师识字。学习器共读了四次文字，分别用于第一次学习、重排、新增行和同名拒绝。其余时候仍逐个检查开关图案。

**保留的一次失败。** 最初的标签组合中，“游戏音效”在第二行被正确转写，分数只有 0.50，整组没通过 0.90 门槛。十步回放换用了“角色语音”等能稳定识别的标签。低分样例在上方单独保留，不计入十步。早期较深的开关颜色还曾被识别成额外文字。字体、主题、语言、系统版本都会影响结果。这套回归能检查操作逻辑，不能估算任意页面的识字成功率或速度。

## 在 Mac 上检查自己的截图

在完整仓库内双击 [switch-check.command](../../switch-check.command)。需要 Node.js 20 或以上、本机 Swift 和 Apple Vision。真实图片模式不需要浏览器自动化工具，也不会截取桌面、点击应用或上传文件。

按顺序选择四张不透明 PNG。第一张为切换前，第二张只改变其中一项，第三张恢复第一张，第四张是要检查的当前页面。只用已经授权的可逆操作。四次裁剪的像素范围必须一致，保留完整的文字和开关。优先使用干净的原始截图，避开账号、系统通知、聊天和动画。输出到一个新建的私有 HTML，其中保留了四张图的像素及识别文字。也可以在 `tools/cue-choice/` 运行命令。

```sh
./switch-check.command before.png changed.png restored.png current.png new-report.html
```

报告中的 A、B 只表示切换前后的两个图案。单凭截图无法判定 A 是开还是关。四图工具没有控制应用的能力，不会给代理注入记忆。实际学习的输入来自已有代理完成并验收的真实操作。它不要求用户为系统预先点击一遍，也不会故意把开关拨来拨去收集数据。

## 接到现有 Computer Use 代理

上游将任务明确为“把指定名称的开关设为指定状态”。仅支持同一已授权、无破坏性操作的独占设置面板。可使用仓库里的 `createPixelPage`，或提供同样的原生宿主接口。下列接线示意中的宿主、教师、现场许可和复核必须由接入方提供。完整离线实例见 [switch-demo.cjs](../../switch-demo.cjs)。

```js
const {createSwitchPilot} = require('./switch-pilot.cjs');
const {createMacOCRWorker} = require('./macos/ocr-worker.cjs');
const recognize = createMacOCRWorker();
const pilot = createSwitchPilot({host, recognize, decide, review, permit});
try {
  for await (const {text, on} of requests) {
    const result = await pilot.run({text, on, allowLocal: true,
      timeoutMs: 30000, dispatchWithinMs: 10000});
    if (result.status !== 'changed' && result.status !== 'already') break;
  }
} finally {
  await settleHostIO();
  pilot.close();
  await recognize.close();
}
```

| 输入 | 接入方的职责 |
| --- | --- |
| `host` | 提供稳定的 context、权限代号 sessionKey、reversibleSurface 和 guardedInput。capture 返回带版本的 PNG。act 消费刚取的截图，并在输入前同步调用 commit。任何状态变化都要推进版本。最后检查到发出事件之间必须保证独占输入。页面语义或账号变化要换连接。 |
| `decide({png,text,on},{signal})` | 交给原代理独立决定。只允许返回单个整数点击点或停止。原代理不接收预测位置。真实模型的图片授权由接入方负责。 |
| `review({before,after,action,text,on},{signal})` | 独立判断业务上的前后状态。必须确认返回的 text 与目标一致、from 和 to 是请求对应的相反布尔状态、onlyTarget 为 true。不能把请求原样抄成验收结果。 |
| `recognize(png,{signal})` | 从整张图读出带矩形和分数的文字。可换用输出同一格式的本机 OCR。仅缓存当前连接内最近四种布局的文字和几何。 |
| `permit({version,action,inventory,intent},{signal})` | 两次确认本屏允许这次动作。action 也可能为空，表示只核对。学习前没有 inventory。学会后须检查完整候选范围。返回 `{allowed:true, uniformPolarity:true}` 必须有独立依据，表示范围可撤销且同款开关的外观和开关含义在整个授权域内一致。任一保证缺失就停止。 |

每次请求默认不允许本地执行。`allowLocal` 是逐次选择。收到一组相邻且通过复核的正反切换后，程序才建立 A/B 外观与开关含义的对应。至少还需在另一个标签、不同位置上用教师完成一次符合预测的切换。若实际任务一直没有这种自然经历，快路径就不会启用。这个版本的脚本教师只用于预设要发生变化的前三个请求，不能代替真实教师。

`changed` 表示通过切换检查。`already` 表示两次复核期间状态已经满足，未发出事件。`handoff` 路径需要重新判断。`inspect` 表示有未确认操作或未结清回调，先检查，不要直接补点。等待 host 的在途工作结束，独立确认后再调用 `forget()` 或关闭重建。不得从截图匹配推断某个真实账号操作一定安全。

## 视觉验收的边界

- [switch-pixels.cjs](../../switch-pixels.cjs) 找出 A→B→A 的变化外框。要求单个连通变化区和两种清晰的内部纹理，模板还包括周围两像素。对新画面重新找出所有同款图案。翻转验收要求目标图案变为另一态，屏幕其余像素完全不变。
- [switch-map.cjs](../../switch-map.cjs) 只接受 2–16 行、统一纯色背景、开关和单行文字一一对齐、标签都在开关同一侧且不重名的面板。开关以外的像素或几何变化会触发重新识字。读取上限为每张 8 MiB、4,194,304 像素。图案、文字和背景之外的变化会导致拒绝。
- [switch-pilot.cjs](../../switch-pilot.cjs) 把当前指令、授权、教师操作和验收串起来。相同的图案可能具有相反的业务效果，系统无法从像素自己证明同向。即时画面也不能证明刷新后仍生效。自绘客户端若没有可信的权限边界、独占输入、同向保证与初次独立复核，只使用离线检查。

在仓库根目录运行以下命令复核。生成回放需要 macOS、本机 Swift、Playwright 和 Chromium。

```sh
node --test --test-concurrency=1 tools/cue-choice/test/switch*.test.cjs
node tools/cue-choice/switch-demo.cjs new-switch-run.html
```
