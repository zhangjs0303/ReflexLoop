# 只从截图找开关 / Screenshot labels

## 本地练习

在 macOS 上双击 `tools/cue-choice/` 的 `screenshot.command`。也可在项目根目录执行下列命令。需要 Node.js 20+、Playwright Chromium 及可运行 Swift / Vision 的 macOS。缺少浏览器依赖时请先看 [MUSCLE.md](MUSCLE.md)。窗口关闭后记忆被清空。

```sh
node tools/cue-choice/playground.cjs --pixels
node tools/cue-choice/practice.cjs --pixels --interactive
```

1. 点击引导按钮完成 A 的三次操作，观察“模拟教师 / OCR”。模拟教师读取真实勾选状态，给出开关语义。OCR 只看本机 PNG。
2. 换到 B，第一次请求需要重新读文字，第二次可以检查是否命中刚才的布局。两次都应无需询问模拟教师。再转到 C 观察它如何在文字和开关上下排列时重新定位。
3. 出现提示时检查是否交还控制权。提示消失后只接受新的请求。关闭窗口可结束练习。没有任何外部模型调用。
4. 原来的 `playground.command` 仍使用网页提供的标签。两种模式下宿主都核对授权清单和点击范围。请勿将练习模式用于真实账户。

## 接入

```js
const {createPixelLabels} = require('./tools/cue-choice/pixel-labels.cjs');
const {createMacOCRWorker} = require('./tools/cue-choice/macos/ocr-worker.cjs');
const {createSwitchPilot} = require('./tools/cue-choice/switch-pilot.cjs');

function connect({host, permit, readState, watchVisit}) {
  const ocr = createMacOCRWorker();
  const pilot = createSwitchPilot({
    host, permit, readState, watchVisit,
    recognize: createPixelLabels({recognize: ocr}),
    pairedMarks: true, edgeTolerance: true
  });
  return {
    run: request => pilot.run(request),
    async close() { try { pilot.close(); } finally { await ocr.close(); } }
  };
}
```

观察器只从像素中提出成列、尺寸一致的紧凑图形。它要求初始布局有 3–16 个边界清楚的控件。若两列都可能是开关则停止。只在用于 OCR 的副本中用背景色遮掉图标，减少将图标误识别为字母的风险。文字必须唯一、清晰、与原图中独立检测到的图案一一对应。在学习页要求识别引擎返回最高置信度，此值不等于业务正确率。新布局复用既有图案定位和原图验收。形状复杂、背景有动画、文字太小或 OCR 不确定时可能交权。

定位器不接收 DOM、目标名称或正确框。宿主独立批准完整清单，教师只读当前图和标签，执行仍需要可信的独占输入和可撤销开关。不能由 OCR 批准点击。主机回调和停止语义见 [MUSCLE.md](MUSCLE.md)。

## 在已有代理中使用 / Existing agents

- Playwright 的 `attachSwitchPanel` 可传入 `pixelOCR: ocr`。定位器只看图片。宿主仍要核对已授权范围内的 DOM 控件。缺少 OCR 结果时停止，不会自动换用网页文字。
- Python 的 `SwitchSession` 可传入 `pixel_labels=True`。沿用宿主提供的 `recognize(png_bytes)`。返回框必须以收到的图片为坐标系，图片可能只是局部裁剪。Node 仍负责状态机，不要求 Apple Vision。
- 启用 `learnFromPeers` 后，若下次图像与刚核验的终图完全相同，可沿用文字和位置。新的目标仍要重新授权和读图。默认的反向操作学习方式不变。

Use `pixelOCR: ocr` in Playwright or `pixel_labels=True` with your Python OCR callback. Return coordinates in the supplied PNG, including small crops. When OCR fails the request stops. A Playwright host still checks the full control inventory against the page before permitting any action. Python hosts supply their own trusted authorization and input. See [integration examples](MUSCLE.md).

For an offline demo on macOS, launch `screenshot.command` and select English. The practice window uses a native-state test reader. No external model is involved.

## 弱文字复核与界面语言

已知为纯英文界面时，可以显式使用 `createMacOCRWorker({language:'en-US'})`。默认仍使用简体、繁体和英文。应在读取题目前选定语言。这个设置不会接收单词列表、目标或控件位置。传入旧的自编译 Swift 二进制时需要重新编译才能使用英文选项。

重复的小图案仅在逐个严格居中、宽高均不超过对应外框的三分之二，且每个都能归属不同的清晰外框时归入外框。偏移、并列或无法唯一确定的列仍会停止。完整候选清单必须由宿主独立核准。

全图定位已有唯一的文字和位置、但某些文字未达到置信度要求时，允许用同一张遮掉图案的图片局部复读。每个弱标签最多一次，每屏最多四处。只有裁剪内仅一行、逐字相同、置信度为 1、框交并比至少 0.8 才能沿用原位置。拒绝缺字、多行、歧义和位置不一致。两次 OCR 可能一起读错，不应将其视为独立校验。复读是点击前的定位成本，拒绝授权以后不能再试。

## English-only surfaces and uncertain text

Use `createMacOCRWorker({language:'en-US'})` for a known English-only interface. The default still reads Simplified Chinese, Traditional Chinese and English. Set the language before looking at the task. Recompile an older custom Swift worker before using this option.

The detector groups strictly concentric, smaller repeated marks within their distinct outer controls. Competing columns still stop the request. An unambiguous but weak OCR line can receive one local crop check, up to four per frame. The crop must produce a single identical word or phrase at confidence 1 with at least 80% intersection over union against the original box. Both views use the same OCR engine and can share a mistake. The owner still has to authorize the entire inventory.

For matched comparisons only, `pilot.run({text,on,allowLocal:true,transferMode:'teacher'})` requires a promoted mark reader for localization but asks the teacher for the value and the final review. With `transferMode:'local'`, the same promoted reader supplies the value. Neither mode can add a training example. A cold reader stops. Omit the option during normal training.
