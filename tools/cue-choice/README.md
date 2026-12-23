# Cue choice · 任务适配器与历史示例

**想让 ReflexLoop 旁观另一个 Agent 的点击？** 从 [MotorMemory 旁观指南](../../docs/motor.md) 开始。2.0 的视觉记忆代码位于 [python/reflexloop](../../python/reflexloop/)。

**To observe an agent's clicks**, start with the [2.0 observer](../../docs/motor.md#english). This directory contains earlier task adapters, their tests and demonstrations. Some adapters also ship in the current packages.

## 选一个入口 · Find a starting point

| 你要做什么 | Guide |
| --- | --- |
| 观察上屏提示怎样改变下屏选择 | [Two-screen replay](docs/screens/TWO-SCREENS.md) |
| 复用可撤销的开关操作 | [Switch transfer](docs/switches/MUSCLE.md) |
| 从多行数据中选择一项 | [Row selection](docs/rows/ROWS.md) |
| 接入网页草稿与表格 | [Playwright drafts](docs/drafts/DRAFT-TABLE.md) |
| 跨页面保留已核验的操作 | [Multi-page workflows](docs/workflows/DRAFT-JOURNEY.md) |
| 对接已有的 Mac 截图代理 | [Desktop screenshot agent](docs/desktop/SCREENSHOT-TARGET.md) |

[完整主题索引 · All guides](docs/README.md) · [离线样例 · Samples](samples/) · [回归测试 · Tests](test/)

只想看演示，下载 [Two-Screens.html](Two-Screens.html) 后离线打开，比较第 6、7 次选择。两次当前画面相同，上一屏的提示不同。演示使用合成页面和脚本教师，不能据此估计真实模型的提速。

Download the replay to compare steps 6 and 7 offline. A scripted teacher acts on synthetic screens. The playback does not measure live model latency.

## 维护说明 · Maintenance

- 从仓库根目录运行带 `tools/cue-choice/` 前缀的命令。其余示例按各自说明切换目录。
- Existing command paths remain valid. The [Playwright adapter](playwright/) and [Mac helpers](macos/) have separate runtime requirements.
- `templates/` holds source files for local report generators. Open the finished pages in `samples/` to view the examples.
