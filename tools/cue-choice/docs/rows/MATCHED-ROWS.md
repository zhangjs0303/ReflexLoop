# 同屏逐步核对 / Matched two-view traces

[English](#english) · [重启后复用 / Restart](CHOICE-RESTART.md) · [双屏操作](PYTHON-SCREEN-ROWS.md) · [教师接入](SCREEN-HARNESS.md) · [检查器](../../compare_rows.py)

比较两个使用相同视觉定位器的决策流程。两边从空会话开始，用同一套画面和输入检查。直通模式每步让教师选一行，再读两次开关。复用模式让已核对过的本地规则承担其中一部分判断。两边都可以校准图案、识别新布局、拒绝不一致的结果。

## 为什么需要单独的开关

旧接口的 allow_local=False 同时限制了已学开关图案向新面板迁移。在十步示例第 6 步，直接关闭两项复用会因 mark-transfer-unavailable 停手。该选项的原有含义保持不变。

新选项在创建会话时确定。用 `SwitchSession(..., always_ask=True)` 连接 ScreenSource，再调用 `session.run_rows()` 或 `session.run_rows_on_arrival(ready)`。两项本地决策参数均保持默认关闭。直通组仍使用同一个视觉定位器和图案校验，模型判断与已确认状态冲突时仍停手。需要区分这个有共同护栏的对照与独立运行的通用桌面代理。

## 离线运行

按[双屏环境说明](PYTHON-SCREEN-ROWS.md)安装依赖，在仓库根目录执行。两个命令的选择和状态教师都是本地脚本，无在线推理。使用独立的新文件名保留此前的运行。如果中途终止，保留已写出的行，检查器会报告不完整。

```sh
python3 tools/cue-choice/row_practice.py --screen --always-ask --trace > direct.jsonl
python3 tools/cue-choice/row_practice.py --screen --trace > reuse.jsonl
python3 tools/cue-choice/compare_rows.py direct.jsonl reuse.jsonl
```

检查器只依赖 Python 标准库。它要求两份十步记录完整，按步核对任务、模式、来源截图、目标面板初末图、提交前截图、识别出的表格、目标名称、两次动作授权和浏览器事件。检查器还根据记录中的日期重新计算最早或最晚的行，避免两组同时选错却通过比对。图像与授权用 SHA-256 摘要表示。每步还要求同样的 Watch 模式、标识和身份采样次数，调度抖动也可能使严格配对失败。摘要可以帮助检测画面差异，无法证明记录的真实性或模型能力。

- teacherChoices 是教师选行请求，stateReads 是开关读数请求。开关已满足的步骤也需复核。noTeacher 列出两项都在本地完成的步骤。
- taskMs 为各次请求的合计，withSetupMs 还包含换页、渲染和来源表准备。两者都不含启动浏览器和独立评分。离线替身耗时不能估计在线模型节省的时间。
- liveInferenceVerified 始终为 false。即使使用 Harness 接口，检查器也不能从同一份日志独立确认真实推理。接口测试在 CLI 边界提供预先写好的回答，另外核对两边共同调用的外发 PNG 和提示词。
- 日志含演示表格和可见名称。真实数据请留在私有环境。仓库只提供合成示例和测试。

## English

The direct control and adaptive route use the same local visual locator, watch checks and guarded input. Both calibrate the indicator and may transfer its geometry to new layouts. The direct control asks its teacher for a label and two independent state reads on every successful step. An observed contradiction still vetoes action. This comparison isolates the decision route within a shared controller. It cannot establish performance relative to a standalone general desktop agent.

Simply disabling both local flags also disables transfer in the original mode. In the supplied walkthrough that stops step 6. Use SwitchSession with always_ask=True and a ScreenSource for the direct control. Keep reuse_choice and allow_local disabled on requests. Use a fresh independent session with both flags enabled for reuse.

Run the three commands above on macOS with Chromium, Python Playwright, Node and Apple Vision. Both CLI walkthroughs use local script teachers. The standard-library verifier checks two complete ten-step traces including task data, SHA-256 digests of source, destination and pre-dispatch frames, decoded rows, both action grants, trusted browser events and Watch identity sample counts. It independently recomputes the earliest or latest row from the recorded dates to catch shared mistakes. Scheduling variation can break strict pairing. Keep incomplete traces. Use new output filenames on later runs.

teacherChoices and stateReads count the two teacher roles. noTeacher lists fully local steps. taskMs covers requests. withSetupMs includes navigation, rendering and source preparation. Browser startup and independent scoring are excluded. The verifier always reports liveInferenceVerified as false. Trace agreement cannot authenticate records or establish a live model's accuracy, cost or latency. The separate protocol test substitutes scripted replies at the CLI boundary and checks common outbound images and prompts. Keep logs containing private screen content local.
