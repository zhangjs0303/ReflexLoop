# 第一次见到一个开关，先弄清它现在的状态

若每行还带有独立的长条，见 [小框状态切换](MARKED.md)。它需要宿主逐次确认小框可以独立操作。下面讲的是原有滑块模式。

[单张截图识别](../../samples/switch-one.html) · [已有十步操作回放](../../samples/switch-demo.html) · [四图验收与学习机制](SWITCHES.md)

先在本地试。完整仓库内的 Mac 用户可以双击 [inspect.command](../../inspect.command)，选一张只含开关和标签的 PNG，再选一个尚不存在的 HTML 输出位置。无需先切换一次。需要 Node 20 或以上、本机 Swift 和 Apple Vision。没有自动截屏、模型请求或鼠标输入。报告含原图和文字，请保存在私有目录。

第一张示例中从上到下的滑块依次在右、左、右、右。候选框来自当前图的轨道外边界。文字编号来自独立 OCR。工具不会把左右翻译成开关含义。双列、复杂纹理、标题、裁掉的文字、多个同名标签、低分或形状不一致都可能使整组拒绝。可在 [低分样例](../../samples/switch-low.html) 查看一次正确转写却被拒绝的情形。

## 为什么需要专门的只读接口

原来的坐标教师可能因为“已经满足”或“无法判断”而返回同一个停止信号。新接口让教师只回答“这枚开关当前是什么状态”。程序只给它一张经清理的当前截图和一个精确标签，目标开关值、落点、过去的截图、学习器猜测和前面的回复都留在本地。

| 当前观察 | 处理 |
| --- | --- |
| 教师回答不确定、标签不一致或 JSON 不合法 | 停手。不能把拒答记成成功 |
| 教师报告已经满足 | 保持不动。重新确认权限和画面，再开独立会话看一次，两次一致才返回 already。这个结果不会让本地学习晋级 |
| 教师报告需要改变 | 在本机计算候选中心，复查完整候选范围。点击后重新识别，检查只有目标区域变动且滑块到了另一端，再由新会话独立读结果 |
| 已有足够本地证据，且本次允许复用 | 仍读取当前状态、重新检查权限和效果。既可点一次，也可确认已满足，不需要发图给教师 |

校准需要两次独立验收的正反切换，再加另一个位置、另一个标签的迁移核对。程序不会为了收集这些样本主动做操作。第一次就已经满足的请求可以留下零次点击和零条学习记录。

两个独立会话可能把同一开关的含义一起读反。实际应用还要用可信的设置值或其他独立信号核对方向。若轨道不变，只有滑块移动，变化的像素可能分成两块。当前验收要求变化区域连通，遇到这种情形会返回 `inspect`。动作可能已经生效，请先确认当前状态。

## 接入 DeepSeek Harness

这是明确选择加入的外部模型接口。调用后会发送当前整张截图与标签，可能产生费用。必须先取得图像外发授权。Mac 端使用已安装的 Harness CLI 及已有账号会话，项目不读取密钥。原有图像选择、文字目标和草稿接口保持各自的协议。

在仓库根目录可先检查本机可执行文件和隔离配置。此命令只查看版本与工具配置，不发图片、不调用模型，也不验证账号能否实际完成推理。

```sh
node -e "console.log(require('./vision').checkHarness())"
```

下面是宿主侧的接线片段。host 负责给出当前截图、会话代号、版本以及带最终检查的输入接口。permit 由应用基于真实控件与授权实现。它必须能保证可逆、所有开关含义同向、完整候选范围正确、账号和输入焦点稳定。若这些条件无法保证，请保留只读检查。详细宿主契约见 [开关接入说明](SWITCHES.md)。

```js
const {createHarnessSwitchPilot} = require('./tools/cue-choice/switch-pilot.cjs');
const {createMacOCRWorker} = require('./tools/cue-choice/macos/ocr-worker.cjs');

function connect({host, permit, screenshotConsent}) {
  const recognize = createMacOCRWorker();
  const pilot = createHarnessSwitchPilot({
    host, recognize, permit, allowScreenshots: screenshotConsent
  });
  return {
    set(text, on, signal) {
      return pilot.run({text, on, signal, allowLocal: true,
        timeoutMs: 120000, dispatchWithinMs: 55000});
    },
    counts: pilot.counts,
    async close() {
      pilot.close();
      await recognize.close();
    }
  };
}
```

示例的两个时限是接线示意。每轮只接一个请求。页面持有者要在关闭前等待尚未结束的回调。若收到 inspect，检查实际结果后再重建连接或显式复位，切勿自动重试不确定的操作。点击前的时限涵盖本地识别和教师决策，提交检查通过后，回读与复核仍受整轮总时限约束。

### 权限分开核对

- `allowScreenshots` 必须显式为 true。这是创建连接的条件，不代替逐张授权。
- 如果操作中途撤回授权，宿主要立即中止传入的 signal 或更换 sessionKey。仅在下一次 permit 返回拒绝无法中止当前工作。已经送出的图片或点击不能撤回。
- `permit` 收到 `operation === 'observe'` 时，对当前版本的整张图单独决定是否允许观察。返回普通对象，字段只能有 `allowed`、`uniformPolarity` 和 `allowObservation`。三项严格为 true 才继续。图像获准后还会重新截图，与申请时核对。在处理结果时也要单独检查这一授权。
- 其他 permit 调用只返回 `allowed` 与 `uniformPolarity` 两个布尔值。此时 action 为空表示准备确认已经满足。只有许可这次操作且所有开关语义同向时才继续。示例没有给出自动放行的回调。
- 本地识字和教师读图是两件事。切换前后即使本机能够读出文字，也不能代替两次教师状态判断。若学习完成，局部复用也仍需重新确定状态。不能根据旧图推测这一轮的开关位置。

### 其他视觉代理

`createSwitchPilot({host, recognize, permit, readState})` 支持同样的流程。互斥的旧接口是 decide 与 review。readState 接收 `({png,text}, {signal,guard})`，仅允许返回 `{op:'observed',text,on:boolean}` 或 `{op:'stop'}`。每次都要用全新上下文。外部请求前同步调用 guard 并检查 signal。自定义观察者要自行实现传输隔离和中止。

## 已核对的证据

1. 当前页面没有 DOM 文字和开关对象。自绘 Canvas 的 Mac 读图检查覆盖纯色底、单排对应和相同形状的开关。轨道与滑块必须连续、彼此可区分。方向变化只证明图案移到了另一端。相同画面仍然可能对应不同业务规则。
2. 假 CLI 测试经过真实适配器、提示构造、响应解析和文件清理。对同一标签的一次改变和一次重复请求，四次读图使用四个隔离目录，提示词相同。测试覆盖拒答、重复键、撤权、过期、变色但未移动、错行和复核失败。没有请求外部服务。
3. 另一个后台页面的七个请求使用真实 Apple Vision 和浏览器输入。测试桩从合成应用读取状态来扮演教师。首次已满足，之后走一组正反操作和一次跨行核对，再处理三次本地请求。前四次共八次模拟状态读取，后三次为零。此结果不能说明真实教师答对率或耗时。此前十步回放依然使用旧版脚本教师，没有用新接口替换它的历史记录。

在仓库根目录可以运行以下离线检查。

```sh
node --test --test-concurrency=1 vision/test/harness.test.cjs tools/cue-choice/test/switch*.test.cjs
```
