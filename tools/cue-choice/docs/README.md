# 任务适配器索引 · Adapter guides

[返回 Cue choice](../README.md) · [2.0 旁观学习 · MotorMemory](../../../docs/motor.md)

这里按任务整理旧接口、实现细节和工程回放。每组第一项可作为起点。实际运行前请核对原文中的依赖、权限和数据去向，尤其是需要外部模型的例子。

Start with the first guide in each group. Check prerequisites before running a demo. Some optional teacher integrations send screenshots to a model.

## Screens

- [两屏提示和回放 · Two-screen replay](screens/TWO-SCREENS.md)
- [按文字定位目标 · Named targets](screens/NAMED-TARGETS.md)
- [局部识别 · Region matching](screens/REGIONS.md)
- [提前识别分支 · Branch anticipation](screens/ANTICIPATE.md)
- [动态背景 · Motion](screens/MOTION.md)
- [名称与位置冲突 · Label and slot variants](screens/VARIANTS.md)

## Switches

- [跨面板开关复用 · Switch transfer](switches/MUSCLE.md)
- [验收开关状态 · Switch verification](switches/SWITCHES.md)
- [跨行迁移 · Unseen controls](switches/MARKED.md)
- [从截图读取标签 · Screenshot labels](switches/SCREENSHOT.md)
- [只读开关判定 · Read-only inspection](switches/SWITCH-READER.md)
- [Python 开关适配器 · Python switch adapter](switches/PYTHON-SWITCH.md)

## Rows

- [行选择 · Row selection](rows/ROWS.md)
- [Python 行选择 · Python row adapter](rows/PYTHON-ROWS.md)
- [从表格截图到另一屏 · Two-view selection](rows/SCREEN-ROWS.md)
- [Python 双屏接口 · Python two-view adapter](rows/PYTHON-SCREEN-ROWS.md)
- [双屏教师 · Two-view teacher](rows/SCREEN-HARNESS.md)
- [复用数字片段 · Numeric fragments](rows/SHEET-PARTS.md)
- [逐步对照 · Matched traces](rows/MATCHED-ROWS.md)
- [重启后复用 · Choice persistence](rows/CHOICE-RESTART.md)
- [先观察再接收请求 · Observe before a request](rows/VISIT.md)
- [面板独占 · Panel ownership](rows/PANEL-OWNER.md)
- [返回已核验面板 · Verified panel returns](rows/LOCKED-RETURNS.md)

## Drafts

- [HTML 草稿表格 · Draft table](drafts/DRAFT-TABLE.md)
- [单选组 · Radio groups](drafts/DRAFT-RADIO.md)
- [按表题查找 · Table discovery](drafts/DRAFT-DISCOVERY.md)
- [不同记录网址 · Record URLs](drafts/DRAFT-RECORDS.md)
- [浏览器重启 · Browser restarts](drafts/DRAFT-MEMORY.md)
- [代理重启 · Agent restarts](drafts/DRAFT-RESTART.md)
- [截图代理 · Screenshot decisions](drafts/DRAFT-VISION.md)
- [Python 网页适配器 · Python draft adapter](drafts/PYTHON-DRAFT.md)
- [Python 模型接口 · Python Harness](drafts/PYTHON-HARNESS.md)

## Workflows

- [跨页草稿 · Multi-page drafts](workflows/DRAFT-JOURNEY.md)
- [学习下一步 · Draft routine](workflows/DRAFT-ROUTINE.md)
- [跨页教师 · Shared teacher](workflows/DRAFT-TEACHER.md)
- [发现页面关联 · Page bindings](workflows/DISCOVER-PAGES.md)
- [用同一个接口选页选行 · Image callback](workflows/POINTER-AGENT.md)
- [从代理历史中学习 · Observed draft actions](workflows/OBSERVE-AGENT.md)
- [相对于当前选择 · Relative choice](workflows/RELATIVE-CHOICE.md)
- [保留跨单进度 · Routine restart](workflows/ROUTINE-RESTART.md)
- [跨站迁移 · Site transfer](workflows/SITE-TRANSFER.md)
- [表头映射 · Column alignment](workflows/COLUMN-ALIGNMENT.md)
- [不完整字段下的动作 · Action agreement](workflows/ACTION-AGREEMENT.md)
- [字段咨询 · Field advice](workflows/FIELD-ADVICE.md)
- [保留稳定片段 · Reusable fragments](workflows/FRAGMENTS.md)
- [只读增量回执 · Incremental menu receipts](workflows/INCREMENTAL-MENU.md)

## Desktop

- [自有截图代理 · Screenshot target](desktop/SCREENSHOT-TARGET.md)
- [从 Chromium 到 AppKit · Native checklist](desktop/NATIVE-CHECKLIST.md)
- [截图操作草稿 · Pixel checklist](desktop/PIXEL-CHECKLIST.md)
- [选择视觉教师 · Pixel Harness](desktop/PIXEL-HARNESS.md)
- [直接练习桌面任务 · Desktop practice](desktop/DESKTOP-PRACTICE.md)
