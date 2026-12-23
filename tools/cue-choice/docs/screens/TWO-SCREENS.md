# 两屏之间 · Cue choice

[**没点过这一行，也能一次选对吗？**](../../samples/marked.html) · [怎样从已核对的操作里学](../switches/MARKED.md)

下载 HTML，依次看第 4、5、8 次请求。本地首次打开一行，重复要求时保持原样，出现新提示时停止。合成调音台使用脚本教师、本机 Apple Vision 和真实浏览器点击。

[**同一个标签两边各有一个图形，哪一个才是控件？**](NAMED-TARGETS.md#同一行有两种图形怎么办)　现在可以在 Mac 上用 `inspect.cjs --rows-only` 先读整图，再导出重复行供人核对。图形线索没有输入权限。

[**按钮换了位置，还记得选什么吗？**](../../samples/variants.html) · [按提示和名称复用](VARIANTS.md)

可选的 `variantRecall: 'label-or-slot'` 会保留两种解释。首次换位导致名称和位置不一致时，请教师判断。下面的旧例仍使用图案匹配。

[**一张图能看出什么？**](../../samples/switch-one.html) · [在 Mac 上检查自己的 PNG](NAMED-TARGETS.md) · [用 Harness 只读确认开关状态](../switches/SWITCH-READER.md)

[**重复请求与开关状态**](../../samples/switch-demo.html) · [四图核对](../../samples/switch-check.html) · [识字不足的样例](../../samples/switch-low.html) · [把开关验收接到代理](../switches/SWITCHES.md)

[**点击前的两帧**](../../samples/motion.html) · [本机检查短录像](../../Motion-Reader.html) · [页面持续播放动画时的接入条件](MOTION.md)

[**十轮实际点击**](../../samples/word-route.html) · [**两张图对照**](../../samples/compare.html) · [局部识字与接入方法](REGIONS.md)

[**暂停本地选择与 Mac 预读**](ANTICIPATE.md) · 遇到已知分岔，单独交回原代理一轮。预测到熟悉画面时可提前做本机 OCR。

**上一屏闪过一个图案，下一屏换成五个选项。当前画面相同，选哪一行取决于刚才看到的提示。**

[两屏对照回放](../../Two-Screens.html) · [可运行的 Canvas 示例](../../demo.cjs) · [通用接口](../../index.cjs) · [Playwright 适配器](../../page.cjs) · [视觉教师适配器](../../teacher.cjs)

在 GitHub 打开回放文件，点 **Download raw file**，下载后用浏览器打开。页面离线运行。点“遮住上一屏”比较第 6、7 次的列表，再把提示显示出来。这个按钮只切换显示。可以逐次查看所有八次操作。

[**两屏文字定位和 macOS 离线读图**](NAMED-TARGETS.md) · [中文样例](../../samples/chinese.html) · [低分停手样例](../../samples/swapped.html)

上面的 Canvas 回放使用像素模式。如果现有代理能说出完整选项名，另可接入文字模式。两条路由共用当前屏内的同一定位规则，点击前复查控件表。单独检查本地截图可在完整仓库中打开 `inspect.command`。

## 看到了什么

- 在这个原创的离线 Canvas 示例中，前 4 次是脚本教师操作。第 3、4 次本地先提交预测，再由教师实际选择并核对。第 5–8 次由本地完成，仍逐次检查结果。
- 第 6、7 次的候选列表 PNG 逐字节相同，两次在浏览器中实际选中第 1、4 行。第 8 次的图案和顺序也变了。页面记录鼠标按下、松开、点击及最终高亮。脚本教师在另一空白浏览器上下文中只按两张图的像素匹配。绘图和验收代码有答案，学习器和教师都不接收答案、选项坐标表、回合号或后续题目。
- 在同一目标下，若一个确定性策略只读当前图，它对同一输入必须给出相同动作。所以这两次至多答对一次。为排除靠轮次区分的解释，配套单测让两份独立记忆先经历相同的已核验操作，到同一轮只替换上屏提示，核对两次本地选择随之改变。
- 这是工程功能检查。熟练后实际少问了脚本教师，尚未测量真实在线模型的时间收益。等候换屏、截图、识别和复核仍有开销。已知任务规则时，直接比较图案也能解决本例。

## 学到什么

一轮包含三张图。先捕获只读提示，再由宿主等待紧接着的候选页，最后读取点击后的结果。路由器把提示和候选图按原尺寸上下排列，交给现有的视觉匹配学习器。代理决策与本地预测用相同的过去和当前画面。宿主只接收当前屏坐标。

学习器从教师点击引起的局部高亮识别行，保留固定行、固定图形、跟随某个参考图形等候选解释。只有剩下唯一的零偏移参考匹配，见过不同输出和位置，并且在新输出上通过至少两次独立预测核对，才允许本地选择。启用本地只表示可以尝试，不能强制命中。默认每累计 7 次本地执行会要求一次教师抽查。成功的本地点击不会给自身增加教学证据。

这仍使用预设的视觉关系族。要求匹配的图案可辨认、列表稳定，且高亮能从前后截图中分离。未知像素或歧义可交回教师。任务目标、作用域、尺寸分开记忆，同一宿主最多保存四份，按最近使用顺序淘汰。切换目标后不会把旧任务的选择照搬过去。相同目标下看不见的业务变化仍需宿主独立发现。

## 在现有代理旁使用

这是一份独立的源码预览，使用仓库内的 Vision 模块。保留仓库目录结构。无需改动已发布的 SDK。导入模块不会打开浏览器或启动模型。

```js
const {createCuePageRouter} = require('./page.cjs');
const {pairTeacher} = require('./teacher.cjs');

// page 是独占的、只允许可撤销选择的 Playwright 页面。
// vision 是已有的截图代理。其 decide 收到一张上下拼接的干净 PNG。
const router = createCuePageRouter({
  page, context, reversibleSurface: true,
  authority, epoch, awaitChoice, permit,
  decide: pairTeacher(vision),
  checkOutcome
});

async function onReady(scope, goal) {
  return router.run({scope, goal, allowLocal: true, timeoutMs: 60000,
    dispatchWithinMs: 30000});
}
```

在整个会话中复用同一个 router。所有调用结清后运行 `router.close()`。可直接看 demo.cjs 中的完整宿主。单图代理适配器会提示模型上半张只供阅读，要求它用整图坐标回答。点在上屏、坐标不合法、答复不确定或模型中止均停手。真实服务会看见两张图和目标，仅可在已有授权时接入。示例不调用任何模型服务。

| 宿主函数 | 责任 |
| --- | --- |
| `authority()` | 同步返回当前账号、窗口和授权代次的非空字符串。切换时必须变化，变化后创建新会话。 |
| `epoch({page,signal})` | 给当前画面返回可信的正整数版本。重复读取不推进。候选页紧接提示页，版本恰好加一。选中结果再前进。不能按截图次数生成版本。 |
| `awaitChoice({page,signal})` | 等待本轮的下一页。实际接入时只等待，不注入输入。演示中由合成环境在这里推进。 |
| `permit({page,action,signal})` | 确认该点仍是可逆、准许输入的选项。严格返回 true 才继续。不可用这一步提示正确行。 |
| `checkOutcome({cue,before,after,action,goal,signal})` | 两条路径使用相同的独立验收。选中了哪行、业务上是否应该选这一行都要确认。 |

原生或非网页宿主可用 `createCueRouter({host,decide,checkOutcome})`。其中 host 必须提供稳定的 context、sessionKey，显式声明 reversibleSurface 和 guardedInput 均为 true。每帧是带 PNG 字节和正整数版本的对象。两图同宽，合计最多 4,194,304 像素。具体可对照 test/contracts.test.cjs。

- `host.capture({signal})` 读取当前画面。`host.next(pinnedCue,{signal})` 等待下一画面并返回新帧，声明两者相邻。不能跳过中间弹窗。
- `decide({cue,png,goal,width,height},{signal})` 只看去除元数据的提示图、当前图和目标，返回 `{op:'click',x,y}` 或 `{op:'stop'}`。这里的 x、y 是**当前图**坐标。接收单张截图的代理可以用上面的 pairTeacher 转换。
- `host.act(live,action,{signal,commit})` 按最新帧再次确认像素、焦点、权限和可逆范围。输入前同步调用一次 commit()，成功后立即发送，再返回结果帧。宿主必须保证最后检查到输入期间没有其他写入者。超时从本轮开始计算，也包括等待候选页。Playwright 本身无法提供原子输入保证。
- 只有 status 为 selected 才表示已完成。未确认的输入禁止重试。若 pendingHost 为真，必须等原回调结束。中途换屏失败或回执不可信时，先核实现场并重新对齐到新的提示页，再调用 forget()。重置清空学习记录，不放行旧版本。
- 需要纯教师直通时，单独创建带 `direct:true` 的路由器，运行时用 `allowLocal:false`。仅将普通路由器的 allowLocal 关掉仍会旁观学习。

## 复现

建议 Node.js 20 或以上，完整示例另需 Playwright 和 Chromium。所有命令在 `tools/cue-choice/` 执行。文件输出要求新文件名。测试使用合成图像和隔离的本地浏览器，缺少依赖时应检查跳过项。

```sh
node --test --test-concurrency=1 test/*.test.cjs
node demo.cjs /tmp/rl-cue-run.json
node report.cjs /tmp/rl-cue-run.json /tmp/rl-cue-review.html
```

报告生成器专用于这个演示，独立核对 5 个图案、结果高亮、点击坐标、两屏相等性和路由记录，不能当作通用录像验收器。导出的示例 JSON 含实际截图。自有应用中的图像、操作记录与敏感内容请留在授权环境。

[MITNC-1.0](https://github.com/zhangjs0303/ReflexLoop/blob/main/LICENSE) · **#KeepAIResearchOpen**
