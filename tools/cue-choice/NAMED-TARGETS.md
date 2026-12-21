# 两屏文字定位与本地读图

当前页只有一组选项，选哪个可能取决于上一屏的信息。模型可以直接报出它在当前截图上读到的完整标签。两个步骤分别负责决定选哪个和确认能点哪里。

## 先用一张图片检查

[中文设置页](samples/chinese.html) · [英文原顺序](samples/demo.html) · [英文交换顺序](samples/swapped.html)

在 GitHub 点 **Download raw file**，用本地浏览器打开其中一页，在原图、文字框、候选框之间切换。这些示例使用合成页面和本机 Apple Vision 的实际输出。三页都没有接管鼠标、发送图像或调用在线模型。

本次生成样本时，中文两行均识别成功。英文 GREEN 在下方的识别分数为 1.000，移到上方后虽然字符仍正确，分数降为 0.500。默认门槛 0.90 使整组停止匹配。这个样本说明分数和实际正确性需要分开看。不同系统版本或渲染方式可能产生不同读数。未用这些数据估算识别率或速度。

**检查自己的 PNG** 需要 macOS、Node.js 20 或以上、可用的 Xcode Command Line Tools 和 Swift。保留完整仓库。在 Finder 中打开本目录的 `inspect.command`，选择一张已去除敏感内容的本机 PNG，然后指定一个尚不存在的 HTML 文件。工具将用系统默认应用打开生成的检查页。也可以从终端运行下列命令，不会弹出选择窗口。

```sh
cd tools/cue-choice
node inspect.cjs source.png new-inspection.html
```

- 工具只读取明确选择的一张图。处理真实 PNG 无需安装 Playwright。生成的 HTML 包含原图像素和识别文本，不含输入文件路径。请在本机私有目录保存。写入使用独占新建，不覆盖旧文件。
- 图片应为单帧不透明的 8 位 RGB 或 RGBA PNG，非交错，最多 8 MiB，边长不超过 8192，总像素不超过 8,388,608。重新编码后的图片也需满足大小限制。大于 4,194,304 像素的图只读文字，不建议矩形。建议先把无关区域裁去。
- **粉色框**来自 Apple Vision 文字观察。**绿色框**来自独立的像素几何检查。先找平底色上相互分开的 2–32 个直角矩形。矩形匹配要求每框内有一条完整且不重复的高分文字、可见对比，并且没有落单的文字行。
- 若没有检出矩形候选，工具还会试找 [同列开关](samples/switch-one.html)，把同一行的标签和滑块配对。它只标注滑块在左还是在右。开关状态的独立核验见 [只读观察说明](SWITCH-READER.md)。
- 渐变、动画、标题、角标、图标或其他额外像素都可能让几何检查拒判。仍可查看文字和原始分数。静态图无法证明控件能安全点击或点击会产生什么结果。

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

运行、版本、取消、结果检查及关闭与[两屏文档](README.md)相同。非网页宿主可给 `createCueRouter` 同样传入 `readTargets`。也可接入仓库中已有的 `createTargetHarness`。在线代理会收到去除 PNG 附加信息的两屏拼图和目标，只有获得相应授权才能使用。示例没有启动它。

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

从本目录运行。生成合成图片和完整集成测试需要 Playwright 与 Chromium。macOS 测试使用本机 Swift 与 Vision，其他平台请检查跳过项。

```sh
node inspect.cjs --chinese /tmp/rl-cn-new.html
node inspect.cjs --demo /tmp/rl-en-new.html
node inspect.cjs --swapped /tmp/rl-swapped-new.html
node --test --test-concurrency=1 test/*.test.cjs macos/test/*.test.cjs
```

[实际鼠标与本机 OCR 集成测试](test/mac-integration.test.cjs) 使用已知可逆的合成页面和固定回复，验证真实 OCR、两次授权、浏览器点击及独立验收。它没有测试模型能否读懂任务。学习和动作复用另见[两屏回放](Two-Screens.html)。

[MITNC-1.0](https://github.com/zhangjs0303/ReflexLoop/blob/main/LICENSE) · **#KeepAIResearchOpen**
