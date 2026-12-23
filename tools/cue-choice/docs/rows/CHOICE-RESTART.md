# 重开后怎样接着做 / Reusing a choice after restart

[English](#english) · [环境准备](PYTHON-ROWS.md) · [双屏识别](PYTHON-SCREEN-ROWS.md) · [逐步核对](MATCHED-ROWS.md) · [Python 接口](../../reflexloop_switch.py)

先从表格里挑出日期最早的服务，再去另一屏把它的预览打开。浏览器关掉后，明天的服务名、日期、顺序都可能变。可以保留两种经验，分别决定选谁和怎么看开关。重新打开时，两个判断都要通过当前画面的检验。

## 自己试

按环境准备安装 Python Playwright、Chromium、Node 和 macOS Swift 命令行工具。在仓库根目录运行。演示使用本地 Apple Vision、隔离的无头 Chromium 和脚本教师。临时目录在结束时清理。若要保留日志，请每次使用新文件名。

```sh
python3 tools/cue-choice/row_practice.py --screen --restart
python3 tools/cue-choice/row_practice.py --screen --restart --always-ask --trace > restart-control.jsonl
python3 tools/cue-choice/row_practice.py --screen --restart --trace > restart-reuse.jsonl
python3 tools/cue-choice/compare_rows.py restart-control.jsonl restart-reuse.jsonl
```

第 5 步之后，Python 关闭浏览器和 Node 工作进程，重新启动两者。两个组都重新扫描新屏，直通组每步询问脚本。表格和开关状态都在本地处理时，输出的 choice 和 switch 两列都写 local。

| 步骤 | 复用组会做什么 | 原因 |
| --- | --- | --- |
| 6 · B | 教师选 Mail，检查动作前后的开关 | 新表核验选行规则，新开关重新核验图案 |
| 7 · C | 本地选 Gray，重新定位后点击 | 同一指令，换标签和位置 |
| 8 · C | 教师选 Blue，本地处理开关 | 指令改成了最晚日期 |
| 9–10 · C、B | 本地选 Mint、Chat | 指令恢复，选行经验仍在 |

计时只覆盖每步操作，浏览器与工作进程的重启、写盘、独立评分不在其中。脚本请求数只能描述经过哪些判断，无法估计在线模型速度或准确率。

## 接入自己的应用

只用于独占、可撤销的开关。先按双屏识别或结构化行的示例接入自己的宿主。下面的 host 是原有 SwitchSession 构造参数字典，包含 row_source、authority、visit、capture、permit、act、read_state 等。应用负责固定账号、任务含义、授权范围和实际效果。保存前由宿主独立检查业务结果。

```python
from reflexloop_switch import SwitchSession

async def handle(host, directory, verify):
    options = dict(directory=directory, domain="myapp-tenant-preview-v1",
                   retainEvidence=True, retentionMs=86400000)
    async with SwitchSession(**host, choice_memory=options) as session:
        outcome = await session.run_rows(reuse_choice=True, allow_local=True)
        if (outcome.get("choice", {}).get("accepted") and
                outcome["choice"].get("retained") and await verify(outcome) is True):
            await session.save_and_close()
        return outcome
```

- choice_memory 适用于 RowSource 和 ScreenSource，默认关闭。上例只保存选行证据。可另用 memory 参数显式开启 retainCrops，单独保存两块开关图案。图案必须已通过晋升，才能保存。两份记录分开提交，后一次保存失败时前一次可能已写入。出错后请检查当前状态，勿自动重试动作。
- 选行记录含候选规则的对错、输入、名称、位置及任务的摘要与审核进度。它不需要截图、原表、点击坐标或授权。摘要仍可能泄露低熵信息。每个账号、任务版本和模型配置使用独立的可信私有目录和 domain。仅支持本地 macOS 或 Linux 文件系统。密钥与记录同机，无法防护拥有同一账号权限的读取者或整个目录被回滚。
- 账号标识、来源模式和列配置必须匹配。按完整指令、目标开关值、列名和类型分别检索。最多八种指令与结构组合，每种最多 256 条事件。默认保留 24 小时，可设 1 秒至 30 天，从首次建立起算。达到上限请使用新的空会话重新学习。
- 打开即取走上次的选行证据。普通关闭、异常退出都不会自动写回。保存要求本次工作进程处理的所有行请求均被接受并保留。新进程取用后旧进程不能再覆盖选行记录。宿主仍须独占输入。
- 对已经练熟的规则，第一次恢复时先问教师。只有先前教师样本中未出现的输入值组合、有唯一预测、教师同意且操作通过验证，才恢复本地选行。相同输入改标签不能解锁。每连续本地选行五次会再询问教师。复核分歧在动作授权前停止。出现 inspect 时先人工检查实际结果。
- 过期只限制使用。删除已关闭会话的选行记录时，在仓库根目录使用下面的命令，替换目录、domain 和保留时长，确保与打开时一致。图案记录独立清理，见 [开关记忆](../switches/MUSCLE.md)。

```sh
node -e 'require("./tools/cue-choice/choice-store.cjs").eraseChoices({directory:process.argv[1],domain:process.argv[2],retainEvidence:true,retentionMs:86400000})' "$PRIVATE_DIR" myapp-tenant-preview-v1
```

## English

Use the commands above from the repository root with Node, Python Playwright, Chromium and macOS Apple Vision. Both offline walkthroughs close Chromium and the Node worker after A and open fresh ones for B and C. Python coordinates the two sessions. The demo uses local test readers and removes its temporary directory. It makes no online inference calls. Timings exclude startup, restart, saving and scoring.

On B, the first new table checks the saved prediction against the teacher. A verified switch change independently checks the indicator crops. On C, the next choice can be local even though the labels and positions have changed. The reversed instruction requires a separate decision. The original rule is available when the original instruction returns. The direct control always asks for a name and both state reads.

The Python snippet takes existing owner callbacks, a private absolute directory and an independent async verifier. Use choice_memory for row evidence with either RowSource or ScreenSource. The option is off by default. Keep exclusive control of reversible inputs. Pin the owner, account and task version. Use a separate directory and domain per scope. Choose memory with retainCrops separately for promoted switch templates. These saves are independent. If the second fails, the first may already be committed. Inspect uncertain effects before taking further action.

Records contain candidate agreement votes, audit events and fingerprints. Treat them as sensitive. No raw tables, images, grants or coordinates are required for row evidence. The local POSIX store keeps its key on the same machine. A compromised account or rollback of the entire directory is outside its protection. TTL is one day by default, measured from creation, configurable from one second to 30 days. Expiration does not delete files. To erase a closed record use the command above with the original settings.

Opening consumes the previous evidence. Explicit save_and_close writes it back only after retained and accepted row requests. Ordinary close discards it. Up to eight instruction, polarity and typed schema combinations can each retain 256 events. A restored mature rule needs a unique prediction, fresh values relative to its teacher examples, agreement and a verified outcome. Renaming the same rows is insufficient. Five consecutive local uses trigger another teacher check. Disagreement at recheck or audit stops before input approval. The owner remains responsible for independent semantic validation.
