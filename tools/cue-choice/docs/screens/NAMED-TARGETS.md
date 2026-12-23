# 两屏文字定位与本地读图

当前页只有一组选项，选哪个可能取决于上一屏的信息。模型可以直接报出它在当前截图上读到的完整标签。两个步骤分别负责决定选哪个和确认能点哪里。

## 先用一张图片检查

[中文设置页](../../samples/chinese.html) · [英文原顺序](../../samples/demo.html) · [英文交换顺序](../../samples/swapped.html)

在 GitHub 点 **Download raw file**，用本地浏览器打开其中一页，在原图、文字框、候选框之间切换。这些示例使用合成页面和本机 Apple Vision 的实际输出。三页都没有接管鼠标、发送图像或调用在线模型。

本次生成样本时，中文两行均识别成功。英文 GREEN 在下方的识别分数为 1.000，移到上方后虽然字符仍正确，分数降为 0.500。默认门槛 0.90 使整组停止匹配。这个样本说明分数和实际正确性需要分开看。不同系统版本或渲染方式可能产生不同读数。未用这些数据估算识别率或速度。

**检查自己的 PNG** 需要 macOS、Node.js 20 或以上、可用的 Xcode Command Line Tools 和 Swift。保留完整仓库。在 Finder 中打开 `tools/cue-choice/` 的 `inspect.command`，选择一张已去除敏感内容的本机 PNG，然后指定一个尚不存在的 HTML 文件。工具将用系统默认应用打开生成的检查页。也可以从终端运行下列命令，不会弹出选择窗口。

```sh
cd tools/cue-choice
node inspect.cjs source.png new-inspection.html
```

- 工具只读取明确选择的一张图。处理真实 PNG 无需安装 Playwright。生成的 HTML 包含原图像素和识别文本，不含输入文件路径。请在本机私有目录保存。写入使用独占新建，不覆盖旧文件。
- 图片应为单帧不透明的 8 位 RGB 或 RGBA PNG，非交错，最多 8 MiB，边长不超过 8192，总像素不超过 8,388,608。重新编码后的图片也需满足大小限制。大于 4,194,304 像素的图只读文字，不建议矩形。
- **粉色框**来自 Apple Vision 文字观察。**绿色框**来自独立的像素几何检查。先找平底色上相互分开的 2–32 个直角矩形。矩形匹配要求每框内有一条完整且不重复的高分文字、可见对比，并且没有落单的文字行。
- 若没有检出矩形候选，工具还会试找 [同列开关](../../samples/switch-one.html)，把同一行的标签和滑块配对。它只标注滑块在左还是在右。开关状态的独立核验见 [只读观察说明](../switches/SWITCH-READER.md)。
- 渐变、动画、标题、角标、图标或其他额外像素都可能让几何检查拒判。仍可查看文字和原始分数。静态图无法证明控件能安全点击或点击会产生什么结果。

## 同一行有两种图形怎么办？

当上述两种方式都没有找到候选，工具还会检查 [成排的图形](../../row-patterns.cjs)。例如一列不同的短标签，每个左侧有小框，右侧有长条。小框可能是图标，长条可能是进度显示。靠近文字无法确定它们的功能。

1. Apple Vision 先读整张图片。保留分数至少为 0.90、名称唯一且文字框不重叠的短标签。无关行不必满足这些条件。
2. 在各标签上方和下方估计局部底色，以字高为尺度向左右寻找显著轮廓。只保留一侧紧凑、另一侧细长的组合，允许整组镜像。在至少三个不同标签上检查行距、两端位置、形状尺寸是否相近。
3. 同行图形共用一个编号。绿色标小框，蓝色标长条。结果中的 `patternRows` 和 `patternBoxes` 分别表示行数和图形数。即使找到了重复布局，仍有 `rectangles: 0` 和 `matched: false`。这些图形没有进入执行器，也不提供开关状态或点击坐标的授权。

如果想保留整张图的 OCR 上下文，只导出这几行，在 `tools/cue-choice/` 运行下面的命令。

```sh
node inspect.cjs --rows-only source.png focused.html
```

这会先检查整图，再取所有入选图形和标签的外接区域，沿用原始识别分数。没有对应布局时不导出，不会回退保存整张图片。普通模式仍保留整张图。输出文件须使用新名字。局部图内仍可能有私人信息，使用前请先检查。

**适用边界**　这是静态图的几何提示。先裁图再识别可能改变 OCR 分数和文字框的位置。不同皮肤、屏幕比例、半透明叠层或手柄偏移都可能使检查失效。系统没有根据应用名、具体文字或屏幕绝对位置决定结果。要验证实际功能，还需要知道何时允许操作，以及操作后哪些状态应该改变、哪些应该保持原样。

合成图回归测试可在仓库根目录运行 `node --test tools/cue-choice/test/row-patterns.test.cjs`。覆盖镜像、缩放、额外文字、弱分数、缺失形状、冲突和局部导出。测试通过不能推断其他软件的命中率。

### 三张图里，哪里变化了又恢复了？

已有三张同范围的 PNG 时，可在 Mac 上双击 [三图核对](../../row-change.command)，依次选操作前、变化后和恢复后的画面。它只读取选中的文件。不要拿前面的局部报告代替原始 PNG。也可直接调用下方命令，默认输出 JSON，增加 `--summary` 则输出中文。

```sh
node row-change.cjs before.png changed.png restored.png
```

只用第一张的 OCR 和图形定义区域，后两张不能决定候选位置。三个输入必须是相同尺寸、最多 4,194,304 像素的静态 PNG。第三张的 RGB 必须逐点恢复。第一张和第二张之间的全部差异必须局限于同一图形，至少 8 个像素各有一个颜色通道变化不小于 16。阈值是工程筛选条件。

| 返回状态 | 如何解读 |
| --- | --- |
| single-region | 一处图形变化且已恢复，报告对应文字和 compact 小框或 track 长条 |
| no-layout / no-change | 缺少对应布局，或前两张完全一样 |
| multiple / outside | 同时变了多处，或框外也有变化 |
| weak / not-restored | 变化不足，或第三张仍有残余差异 |

鼠标光标、动画和压缩噪声都可能导致无法归因。即使报告 single-region，三张图也不能证明功能含义、变化原因或操作权限。程序不触发输入，输出可能包含命中行的文字，适合留在本机。

## 已有视觉代理如何接入

以下是新增的可选接口，默认像素接口保留。没有传入 `readTargets` 时，仍按原有坐标模式执行。指定读取器时，`decide` 只能返回 `{op:'select',text:'完整文字'}` 或 `{op:'stop'}`。不要同时返回文字和坐标。

```js
const {createCuePageRouter} = require('./page.cjs');
const {createWebTargets} = require('./sdk.cjs');
const {pairTargetTeacher} = require('./teacher.cjs');

// vision 是已有的单图文字决策代理，返回完整选项名或停手。
// 由获准的应用提供下列独占控制、切屏和结果判断函数。
const router = createCuePageRouter({
  page, context, reversibleSurface: true, authority, epoch, awaitChoice, permit,
  decide: pairTargetTeacher(vision),
  readTargets: createWebTargets({page, selector: 'main > button'}),
  checkOutcome
});
```

运行、版本、取消、结果检查及关闭与[两屏文档](TWO-SCREENS.md)相同。非网页宿主可给 `createCueRouter` 同样传入 `readTargets`。也可接入仓库中已有的 `createTargetHarness`。在线代理会收到去除 PNG 附加信息的两屏拼图和目标，只有获得相应授权才能使用。示例没有启动它。

1. 首先由教师或本地学习器独立提议。模型只见上一屏、当前屏和指令。视觉记忆看原尺寸叠放的两张图。两边都不会先得到选项表、坐标或正确行号。
2. 定位器只处理当前屏。`readTargets({png,width,height,version},{signal})` 必须返回完整的 2–128 个已授权矩形，每项含 text、x、y、width、height。重名、交叠、非法框或缺失都必须停手。正规化仅用于拒绝容易混淆的重复，不会给近似名称放行。
3. 教师的完整原文须精确命中。复用组必须先独立落在一个获准矩形中，不能靠最近邻补救。两条路径最终都取该框整数中心。这是两屏工具的约定，原有单屏 1.3 接口没有修改。
4. 输入前重新取图，再次读完整清单。顺序、文本或任何框变化都不输入。宿主还要在真正派发时重新确认授权和画面。无论谁提议，都要按同一标准检查结果。验收回调多收到只读的 `target`，可核对实际选择与业务目标。
5. `result.grounding` 提供本次状态、读取次数和两次读取耗时合计。成功定位为 matched。它不代表业务验收成功，完整结果仍看 `result.status`。等待页面、定位和复核均计入 `elapsedMs`。本地执行也可能不划算，需在具体应用上比较整批时间。

## Mac 无控件树时

```js
const {createMacTargets} = require('./mac.cjs');
const readTargets = createMacTargets({
  regions: authorizedRectanglesForCurrentFrame,
  minConfidence: 0.90
});
// 将 readTargets 传给上述任一路由器。应用结束后执行
// await readTargets.close();
```

每个独占会话创建一个读取器。regions 在两次读取时都要重新授权，返回该版本所有可逆控件的矩形，不能给出答案。系统没有可信的范围授权和独立验收时，请只运行检查页。`proposeRectangles(png)` 输出几何建议或 null，单独使用它无法授权。

Mac 读取器先核对版本及整张图片。首次读取做一次本机 OCR，再读时仅当同版本、PNG 逐字节等价且不超过 15 秒，才可以复用前一次文字观察。它仍重新读控件范围、检查置信度、包含关系和文本唯一性。第三次读取、同版本换图或版本倒退都会被拒绝。即使画面一致，新版本也要重新 OCR。调用 `readTargets.stats()` 可检查常驻进程启动次数、实际识别次数和复用次数。用完应关闭读取器，及时丢弃暂存的文字和进程。

## 复现本机检查

从 `tools/cue-choice/` 运行。生成合成图片和完整集成测试需要 Playwright 与 Chromium。macOS 测试使用本机 Swift 与 Vision，其他平台请检查跳过项。

```sh
node inspect.cjs --chinese /tmp/rl-cn-new.html
node inspect.cjs --demo /tmp/rl-en-new.html
node inspect.cjs --swapped /tmp/rl-swapped-new.html
node --test --test-concurrency=1 test/*.test.cjs macos/test/*.test.cjs
```

[实际鼠标与本机 OCR 集成测试](../../test/mac-integration.test.cjs) 使用已知可逆的合成页面和固定回复，验证真实 OCR、两次授权、浏览器点击及独立验收。它没有测试模型能否读懂任务。学习和动作复用另见[两屏回放](../../Two-Screens.html)。

[MITNC-1.0](https://github.com/zhangjs0303/ReflexLoop/blob/main/LICENSE) · **#KeepAIResearchOpen**
