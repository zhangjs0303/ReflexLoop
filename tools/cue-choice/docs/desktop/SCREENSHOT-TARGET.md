# 让自己的代理边做边学 / Plug in a screenshot agent

[English](#english) · [Python 接口](../../reflexloop_pixel_harness.py) · [离线例子](../../check_desktop_agent.py) · [测试](../../test/test_screenshot_target.py) · [DeepSeek Harness](PIXEL-HARNESS.md)

你的代理只需要回答一个问题。给定当前截图和这一步的要求，选择哪个完整按钮名？不确定就返回 `None`。ReflexLoop 在本机定位、请求点击许可并核对结果。操作重复后，已验证的步骤可以跳过这次提问。原有的结构识别、权限检查、整单验收仍要运行。

## 先试一下

在仓库根目录运行。示例需要 macOS、Swift、Python 3.10+ 和 Pillow。前两条示例只操作私有 AppKit 草稿，使用本机 Apple Vision 和一个独立 OCR 脚本，无需账号、模型、浏览器和 Node。

```sh
python3 -m pip install Pillow==12.1.0
python3 tools/cue-choice/check_desktop_agent.py
python3 tools/cue-choice/check_desktop_agent.py --direct
python3 -IB -m unittest discover -s tools/cue-choice/test -p test_screenshot_target.py -v
```

加 `--trace` 输出 JSON，加 `--capture 新目录` 保存实际画面。只想确认已安装的 DeepSeek Harness 是否能走到授权入口，可运行以下命令。需要 Node 和本机 CLI，固定拒绝第一次外发，预期结果为 denied、零许可、零点击、零学习。

```sh
python3 tools/cue-choice/check_pixel_harness.py --practice
```

### 为什么最后两张可以完全跳过教师？

七个栏目互相独立，任务明确允许任意顺序。演示脚本在菜单上总是点当前最上面的一项。进入表格才按本步文字要求，先筛选合格行，再选分数最高或最低的一行。脚本另起一个 OCR 进程读取交给它的 PNG。它没有预排答案、原生控件、学习器的预测或额外候选框。它与宿主使用相同的 Vision 引擎，识别错误可能相关。最后封存输入后，宿主才读取原生记录并用原始数据复算。

| 合成草稿 | 直通请求 | 复用请求 | 复用组发生了什么 |
| --- | ---: | ---: | --- |
| 1、2 | 各 14 | 各 14 | 观察导航与选行，排除固定行号 |
| 3 | 14 | 14 | 先预测七次选行，再问脚本 |
| 4 | 14 | 7 | 自己开栏，再次核对七次选行 |
| 5、6 | 各 14 | 各 0 | 沿用开栏顺序，在新位置读表、选行 |

第六单换了按钮位置，还交换了两列。直通组先开最上方的 Carrier，复用组找到第五行的 Items。两条路径后续截图可以不同。六单初图逐对一致，每个栏目对应的输入和最终选择均相同。两批各执行 84 次点击，脚本请求分别为 84 与 49。这个数字只描述离线调用路径。两组都没有调用视觉大模型。

固定行程的[旧示例](DESKTOP-PRACTICE.md)要求不同单采用不同顺序，所以分支会继续询问教师。两套示例的任务条件不同。只有顺序不改变业务结果、权限和后续可选项时，才可按已完成栏目集合学习导航。顺序影响结果的应用需另行建模，不能直接启用此示例的自由顺序验收。

## 换成自己的代理

在 `tools/cue-choice` 下使用。传入受信的异步回调。默认拒绝传图。这个封装不提供代码沙箱，远程代理的数据外发与费用由接入方控制。

```python
from desktop_practice import practice_with_target
from reflexloop_pixel_harness import ScreenshotTarget

async def try_agent(policy, agent, cap):
    async def choose(png, instruction):
        return await agent.choose_label(png, instruction)  # exact str or None

    target = ScreenshotTarget(
        max_calls=cap, authorize_image=policy.allow_exact_image,
        decide=choose, allow_screenshots=True,
    )
    return await practice_with_target(
        target, direct=False, count=6, incremental=True, compare=True,
    )
```

- `practice_with_target` 专用于随附的合成草稿。可将上面的 target 换成 [DeepSeekTarget](PIXEL-HARNESS.md) 走真实 Harness。授权可能产生费用。只检查接线时使用前面的拒绝外发命令。
- `authorize_image(png, instruction)` 必须明确返回 True。它与 `decide` 收到相同的指令和重编码 RGB PNG。移除元数据后，画面上可见的内容依然可读。授权回调必须位于受信边界内。只提交明确获准的图像。
- 每个目标实例在同一事件循环内共享额度。授权后复查原画面再扣一次，取消、回答失败或拒答均不返还。额度统计进入回调的机会。回调内部重试或再调用几个模型由接入方单独记录。
- `direct=True` 逐步询问代理，`direct=False` 从空记忆开始。每次运行新建草稿和学习器。若两组共用目标，其额度会累计。单张 `within_ms` 默认 420000。整批 `batchNs` 含示例编译和应用创建，脚本教师自身的外部准备开销另计。各计时区间有嵌套关系。
- 接入自己的软件时，按 [PixelChecklist](PIXEL-CHECKLIST.md) 提供截图、OCR 与按版本原子点击，再把上述 target 和一个可长期复用的 [DesktopPractice](DESKTOP-PRACTICE.md) 实例传给 [run_pixels](PIXEL-HARNESS.md)。每张草稿使用新的 surface。仅支持受控、可逆、文字分行的清单流程。授权、业务验收和异常后的处置仍归宿主。未知结果、停止或部分失败时先检查已发生的动作。

## English

Use the commands above from the repository root on macOS with Swift, Python 3.10+ and Pillow. The offline reader runs its own Apple Vision process on the supplied PNG. It opens the first visible section, then uses the instruction to select the highest or lowest eligible score. It has no answer list or prearranged itinerary. It shares the host's OCR technology, so recognition errors can be correlated. The independent check uses native data after input is permanently sealed.

The fixture explicitly allows any section order. Direct and learning modes used matching initial screenshots and matched on all 42 tables and choices. Both performed 84 taps. The offline script received 84 requests in direct mode and 49 during practice. On the last two drafts local rules covered all actions, including looking up moved buttons. This is a deterministic integration check with zero live model calls. The older scripted example includes navigation forks and tests a different condition.

Use the Python snippet above with trusted async callbacks. The image policy gets the exact re-encoded RGB PNG and instruction before a decision. Visible contents remain sensitive. Only literal True grants permission. The agent returns one exact label or None. These callbacks run in your process. Isolate untrusted code separately. A granted callback consumes one unit even on later failure, refusal or cancellation. Track nested provider calls separately. Reuse one target on one event loop for a shared budget. Each fixture batch starts with a fresh learner. Its timer includes fixture build and launch, excluding external agent setup.

For DeepSeek, the optional preflight requires Node and a local Harness installation. It refuses export at the first prompt. A live DeepSeekTarget can incur charges. For your own software, use run_pixels with your own PixelChecklist and a persistent DesktopPractice per owner and task. Supply exclusive reversible input, a monotone revision, authorization and independent business review. This adapter expects simple text checklist surfaces. Use set-based navigation only when order cannot change the result, permissions or later choices.
