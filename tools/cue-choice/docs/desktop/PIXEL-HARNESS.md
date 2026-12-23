# 把截图交给谁？ / One pixel interface, two decision paths

[English](#english) · [接入 Python 代理 / ScreenshotTarget](SCREENSHOT-TARGET.md) · [直接在桌面学习 / Desktop practice](DESKTOP-PRACTICE.md) · [接口](../../reflexloop_pixel_harness.py) · [本机预检](../../check_pixel_harness.py) · [跨端离线回归](../../test/test_pixel_harness.py) · [截图格式与宿主责任](PIXEL-CHECKLIST.md)

在受控草稿中，代理可以逐步请 DeepSeek Harness 看图，也可以带着已核验的浏览器经验，只在分支处请它帮忙。两种模式都要识别当前画面、核准操作、按坐标点击、再检查回执。模型只能返回一个完整的按钮名称或停止。它拿不到系统鼠标权限。

## 先做零外发检查

按 [PixelChecklist](PIXEL-CHECKLIST.md) 准备好 macOS、Swift、Node、Python、Pillow 和 Chromium。在仓库根目录运行。

```sh
python3 tools/cue-choice/check_pixel_harness.py
python3 -IB -m unittest discover -s tools/cue-choice/test -p 'test_pixel_harness.py' -v
```

第一条需要本机安装 DeepSeek Harness。程序读取 CLI 版本与隔离配置，把合成的离屏 AppKit 画面送到本机授权回调，固定拒绝外发。正常输出应有 `outcome=denied`、`grants=0`、`taps=0`。它不检查真实账号是否能推理。

第二条在启动前替换 CLI 入口。四张合成网页单通过同一个教师接口练习，实际关闭 Chromium，再打开两份相同的私有 AppKit 草稿。测试在脚本里预设教师回答，检查传输、路由、坐标和结果。可见信息不决定唯一顺序时，真实模型可能停手或走另一条路。

| 离线流程 | 模拟教师请求 | 验收 |
| --- | ---: | --- |
| 四张网页练习 | 53 | 逐张核对浏览器实际选中项 |
| Mac 新单，全程教师 | 14 | 每次打开栏目和每次选行都请求 |
| Mac 同题，复用 | 4 | 第 1、3、11、13 次操作请求教师 |

两条桌面路径的 15 张画面、14 次点击坐标、七条回执都相同。共同请求的图片与任务说明也逐一相同。测试把三段合计 71 个模拟许可放在同一额度下，验证换端不重置。**没有真实模型耗时。** 53 次预热属于复用成本，不能从这张单的差值推断整批回本。两条测试路径都用独立的空白草稿，不要在同一份实际业务数据上执行两遍。

## 接入已有代理

下面是集成片段。允许上传后可能产生真实费用。仅在受信、允许外发、独占、可撤销且无外部副作用的预览环境中使用。不要传桌面全屏、凭证、内部研究材料或个人信息。所有回调的权限归宿主所有。

```python
from reflexloop_draft import DeepSeekTarget
from reflexloop_pixel_harness import run_pixels
from reflexloop_pixels import PixelChecklist

def make_target(policy, cap):
    return DeepSeekTarget(max_calls=cap, allow_upload=True,
                          authorize_upload=policy.allow_outgoing_image)

async def handle(panel, policy, target, skill=None):
    surface = PixelChecklist(record=panel.key, overview=panel.heading,
                             capture=panel.capture, tap=panel.tap,
                             recognize=panel.ocr, retry=panel.retry_ocr)
    return await run_pixels(
        surface, target=target, record=panel.key, goal=policy.goal,
        steps=policy.steps, authority=policy.owner, authorize=policy.authorize,
        permit=policy.permit, verify=policy.verify, skill=skill, within_ms=420000,
    )
```

- 创建一次 target，保留到整批结束。在同一事件循环使用。源端参考 [DraftRoutine](../workflows/DRAFT-TEACHER.md)，传入同一个 `deepseek=target`，启用 `learn_fragments=True`，使用内存会话和 `reuse=True`。不要同时设置存储。核验完成、所有表格都有可用规则之后，在源端会话内执行 `skill = await runner.take_checklist()`，再关闭浏览器。交接限制见 [Checklist](NATIVE-CHECKLIST.md)。
- 省略 skill 走直通。传入浏览器交接的 Checklist 在目标端只读复用，不增加训练样本。传入 DesktopPractice 则开启独立验收后的学习。身份、目标、步骤或单号不匹配即拒绝。授权口令不要当成 owner。owner 是同步返回的非敏感、稳定的主体标识。其余回调为异步。每张单重新创建 surface。
- 步骤为 2 至 8 个栏目，格式如 `{"Route": ("Choose the highest eligible route score", True), "Packaging": ("Choose the lowest eligible packaging score", True)}`。goal 必须说明实际业务顺序约束，行指令须完整。不得让模型猜隐藏的测试顺序。绑定的目标和步骤改变时重新检查流程。
- 允许外发的回调接收规范化 PNG 和任务文本。图上包含单号与已有回执。外发内容不附带本地预测、候选框、预设路径或正确答案。只有明确返回 True，且授权、版本和截图仍有效，才消耗一次额度。后续被拒、取消或失败不返还。
- 无经验的栏目分支才询问教师。并列、读不清、版本改变、权限失效均停止。收到模型回复后核对当前图，点击许可后再核对。已尝试输入而未完成时返回 inspect，需独立检查已发生的效果。不要自动重放。permit 要核准具体动作，verify 要检查真实业务结果。
- `elapsedNs` 计入本次执行和教师端口关闭，排除之前的浏览器练习、应用创建、外部记分。它包含 `teacherPathNs`，后者含补取截图、预检、授权、请求和复查。不能相加。inputs 的时间相对于本单起点，accepted 表示输入接口确认，events 中的 confirmed 才表示已复核画面效果。grants 是授权数，成功与否另查 harness。端到端收益应另计完整批次，包括预热、失败和返工。

## English

Use the two commands above from the repository root with the [pixel dependencies](PIXEL-CHECKLIST.md). The first command requires the installed macOS DeepSeek Harness. It checks the local CLI profile and always denies export of one private AppKit capture. Expect zero grants and zero taps. The second command substitutes both CLI entry points with scripted answers before loading the bridge. It checks four browser records followed by two fresh copies of one desktop record. No provider inference occurs.

The synthetic source consumed 53 mock grants. Direct requested decisions for all 14 desktop actions. Reuse requested decisions on actions 1, 3, 11 and 13. Both desktop paths produced identical rasters, taps and receipts. Shared requests had the same outgoing images and instructions. Scripted labels exercise routing and transport. They provide no live model accuracy, timing or break-even evidence.

The integration snippet above can incur real service charges when allowed. Create one DeepSeekTarget for the batch. Supply it to the [browser routine](../workflows/DRAFT-TEACHER.md#english) with learn_fragments enabled, in-memory storage only and reuse enabled. After verified practice call `await runner.take_checklist()` inside the session, then close the source browser. Omit skill for direct operation. Supply the returned skill for reuse under the original owner, goal and steps. Pass DesktopPractice to learn directly on the desktop with a separate final review. Use a fresh PixelChecklist for every record. The host controls independent authorization, atomic dispatch, revocation and outcome verification on an exclusive reversible draft. The synchronous owner callback returns a stable nonsecret identifier. Other callbacks are async.

The teacher receives a normalized screenshot, including any visible identifier and receipts, plus a task instruction. The goal must describe real ordering constraints. No hidden test plan, local prediction or candidate boxes are appended. Approve only non-sensitive images and tasks. A grant remains spent after cancellation or failure. Ambiguity, invalid labels, unreadable views or changed context stop the run. Inspect partial effects before proceeding. Never retry blind.

Elapsed time includes the nested teacher path, including capture checks, preflight and approval. Input times are offsets from the start. An accepted input still needs a confirmed effect. Budget grants and successful decisions are separate counts. Include practice, setup and recovery when measuring an entire batch.
