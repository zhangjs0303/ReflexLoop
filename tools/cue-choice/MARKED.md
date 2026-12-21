# 第四次，能不能直接操作从没点过的那一行？

[八次请求回放](samples/marked.html) · [接入接口](switch-pilot.cjs) · [变化检查](marked-map.cjs) · [离线示例](marked-demo.cjs)

下载 HTML 在本机打开。点 04、05、08，对照左右两张原始截图。粉框标记浏览器实际收到的点击。脚本教师通过本机 Apple Vision 读文字，从截图里读指示灯状态。测试使用离线 Chromium 和合成调音台，未连接在线模型或真实账号。

| 请求 | 观察和处理 |
| --- | --- |
| 01、02 | 先开 BASS 再关 BASS。每次都请教师分别判断操作前后的状态。两次动作只改变同一处，最后回到原图。程序没有为了学习额外点击。 |
| 03 | 在 LEAD 上先做本地预测，再由教师独立读图。状态、实际效果都和预测相符，这一次仍由教师核对。 |
| 04、05 | TONE 从未点过。第一次打开后重新对照像素，第二次确认已满足，避免把它关掉。 |
| 06、07 | 打开从未点过的 WAVE，再关闭 LEAD。程序逐行读取当前状态，不需要记住所有亮灯组合。 |
| 08 | 页头多了新提示，旧布局失效。没有点击，也没有自动把图片发给教师。 |

整个示例有 6 次浏览器点击。4 次本地请求包括 3 次实际点击和 1 次保持原样。这两种情况都没有调用教师或重新运行 OCR，仍须重新读图并检查授权。这些计数来自功能测试，不能推算实际模型的提速倍数。

## 学到的内容

在第一行的变化区域，记两种已核对的 RGB 图块为 A、B。记 D = B − A。相邻控件的外框底色不同，圆角的混色也会不同。对另一个控件的当前图块 P，如果它对应 A，程序预测另一态为 P + D。如果它对应 B，则预测 P − D。

例如，示例中两个小框圆角处同一颜色通道的读数分别为 32 和 46。第一行点亮后变成 39。第二行的预测就是 46 + (39 − 32) = 53。程序对所有像素的三个通道都做同样的检查。

- 先用整图 OCR 和重复布局提议候选。若 OCR 把小框认成文字前的圆点，会尝试在本地副本里遮去重复且独立的紧凑图形，重新读字。位置必须回到未改动的原图上核对。教师只接收原始画面的像素。参见 [分离文字](mark-labels.cjs)。
- 第一轮校准只允许变化集中在某一个已授权小框内。两次相反切换必须在同一行，衔接帧一致并完全恢复。变化区按相对于小框中心的偏移搬到其他行。若缺少正反请求，就继续由教师处理。
- 对另一行，优先要求图块与 A 或 B 完全相同。若因混色不一致，仅允许最外两像素内有差异，差异像素最多占 10%，而且整个图块只能对应其中一态。预测超出 RGB 范围则退出。校准后每次比较都要求像素严格相等。
- 其他行必须是同一种独立二态控件。只在非来源行完成一次教师核对的切换后才允许复用。其余行并未逐个得到教师核验，依赖宿主对整组控件的保证。
- 任意标签、长条或其他框外像素变化都会使既有布局失效。每次本地点击后，只有目标行可以切换成另一种预期图案。动作后发现异常会进入 inspect，不能直接补点。出现动画、排列改变、交互含义改变或语义方向不同，请停用这一路径。

## 在已有代理里启用

沿用 [只读教师](SWITCH-READER.md) 的输入格式和 [宿主约定](SWITCHES.md)，另加下方显式选项。默认关闭。仅适用于稳定、可撤销、同一权限会话中的单个面板。配套的 [离线示例](marked-demo.cjs) 包含完整的宿主、权限与读图函数。

```js
const {createSwitchPilot} = require('./switch-pilot.cjs');
const pilot = createSwitchPilot({host, recognize, readState, permit, pairedMarks: true});
try {
  for await (const {text, on} of requests) {
    const result = await pilot.run({text, on, allowLocal: true});
    if (!['changed', 'already'].includes(result.status)) break;
  }
} finally {
  await settleHostIO();
  pilot.close();
}
```

- 仅可使用 readState 模式。createHarnessSwitchPilot 同样接受 pairedMarks，真实教师图片仍须单独授权。不能同时使用动画豁免。recognize 必须为可信的本地 OCR。
- 每次 permit 都要独立核对完整候选表、名称、当前版本、可撤销性、点击中心以及各行的二态含义和相互独立性。只有这些条件都成立时才可返回 allowed、uniformPolarity 和 verifiedMarks 三项为 true。读图请求还要显式返回 allowObservation 为 true。请勿仅根据识别器给出的候选确认权限。无法取得独立依据时，只使用 [离线读图工具](NAMED-TARGETS.md)。
- 教师必须看得懂开关含义。两次读图可能同时出错。图块一致也不代表应用内部设置真实生效。会影响账号、资源或外部系统的动作不适用。

## 复现和保留的失败

在仓库根目录用 macOS、本机 Swift、Playwright 和 Chromium 运行。回放文件路径必须尚不存在。

```sh
node tools/cue-choice/marked-demo.cjs my-run.html
REPLAY_VIEWER=1 node --test --test-concurrency=1 tools/cue-choice/test/marked-pilot.test.cjs
```

初次 OCR 读到过带圆点的 BASS 和多出字母的 TONE，整组无法定位。第一版在点击后重新找框，曾因另一行 OCR 变化而拒绝验收。改用点击前固定的候选框，直接比较实际前后像素。随后，跨行复制绝对颜色因圆角混色失败，才改为迁移颜色差。该样例用于开发与回归，无法代表陌生界面上的成功率。
