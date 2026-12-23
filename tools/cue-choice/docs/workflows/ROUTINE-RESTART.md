# 关掉代理，下一张工单还会做吗？ / Restart between tickets

[English](#english) · [离线示例](../../restart_agent.py) · [接口](../../reflexloop_routine.py) · [中断与权限测试](../../test/test_routine_checkpoint.py)

每张工单都新开 Python、Node 和无头 Chromium。前三单练顺序，第四单自己走顺序，继续请教师核对三张表。接着换到 C 站，三张新工单使用本地规则。每次都重新定位控件、读取数据、申请权限、核对回执。

## 本机复现

使用 macOS 或 Linux、本地私有目录和[这里的 Python、Playwright 与 Node 环境](../drafts/PYTHON-DRAFT.md)。在仓库根目录运行。

```sh
python3 tools/cue-choice/restart_agent.py
python3 tools/cue-choice/restart_agent.py --trace > restart.json
python3 -m unittest discover -s tools/cue-choice/test -p test_routine_checkpoint.py -v
```

示例在临时目录中保存学习记录，退出后清理。所有页面由本地脚本生成。教学动作由 Playwright 脚本执行，字段提议使用本地词匹配，模型调用为零。不能从这些耗时推算真实 Harness 的提速。

| 工单 | 新进程读到什么 | 这次做什么 |
| --- | --- | --- |
| A 7001–7003 | 零到两张已通过的顺序样本 | 每单向脚本教师询问一次顺序和三次选行 |
| A 7004 | 三个不同样本确认的顺序 | 本地选页，教师仍操作三行 |
| C 7005 | 已核准的规则 | 两种列解释选出同一行，三张表均本地完成 |
| C 7006 | 上一次的页面结构 | 两列指向不同行，询问一次评分对应的列，独立核准 |
| C 7007 | 字段关系，剩余提问次数为零 | 再次核准字段，按新数据选出不同的行 |

独立测试在空目录直接打开 7007，返回 `transfer-not-ready`，没有导航或选行。示例中的行名后缀是标识符，不能当作屏幕行号。参见[字段询问](FIELD-ADVICE.md)。

## 接入现有代理

在[跨站流程](SITE-TRANSFER.md)的 DraftRoutine 构造参数中显式增加以下配置。单表 DraftSession 的 storage 与此互斥。默认关闭，要求 discover_pages=True。目录由宿主在本地预先创建，选用独立、无同步、无共享的私有目录。

```python
from pathlib import Path

def with_memory(options, private_directory):
    from reflexloop_routine import DraftRoutine
    return DraftRoutine(**options, routine_storage={
        "directory": str(Path(private_directory).resolve(strict=True)),
        "domain": "quotes-v3-policy-2",
        "retain_evidence": True,
        "retain_schema": True,
        "retention_ms": 86_400_000,
    })
```

- 保持同一账户、scope、源站模板、任务、教师类型和策略版本。每个目录对应一份流程。回调逻辑或业务含义变更时，宿主应更新 domain，并用新目录。系统无法识别任意回调内部的语义变化。
- 每次使用 `run(..., reuse=True)` 时，仍由宿主打开当前记录。转站需另行批准，沿用字段对应关系也须核准。选择规则由当前表重新计算。连续五次复用顺序之后，需要回源站重新核对。访问目标站不会刷新额度。
- `checkpoint.resumed` 表示读到已有记录，`local_uses` 是已连续复用顺序的次数。`committed` 为真表示检查点已发布，且在收到回执后权限和时限检查仍通过。它无法证明外部系统已经提交。
- 程序先暂存加密候选，重新核对权限和时限后才请求发布。`checkpoint.published` 为 `false` 表示本单未发出发布请求，`true` 表示已收到正式写入回执，`null` 表示发出请求后没有确认结果。权限在最终发布期间改变时，可能已写入原主体的记录，仍会返回 `inspect` 并停用本轮。先检查实际页面和保存状态，切勿直接重试。
- 每单开始前先持有独占锁并写入待检查标记。未进入页面的目标授权拒绝可原样释放。操作中断、验收失败或状态不明时，后续调用会停下。遇到 `draft-memory-review`，先独立核对页面和实际副作用。确认可以丢弃经验后，用配置相同的空闲新会话显式执行 `await runner.erase_memory()`，再重新学习。删除记录无法撤销点击。强杀进程可能留下 `vault-busy`，程序不会抢锁或重试。
- 记录包含表题、列名、子路径、回执标识、经过核准的字段关系、规则、候选投票、输入与选项指纹、复用及提问余量。不会保存整页截图、完整表格、登录凭据或可执行脚本。界面文字仍可能敏感。私有子目录 `.reflexloop-routine` 内并存密钥和加密文件，无法防御有权读取整个目录的进程或整目录回滚。
- 保留期从首次创建算起，默认一天。过期后再次打开时不再使用旧经验，未解决的待检查标记仍会拦截。没有定时删除服务。最多 32 个目标模板，每张表的历史上限为 256 条。正常恢复只会收紧字段与内置教师的剩余额度。删除、过期、更换目录或多账户的全局费用上限由宿主管理。

## English

Run the commands above from the repository root. The offline fixture starts a fresh Python worker, Node child and headless Chromium for each ticket. A scripted agent practices on A. On C the routine makes nine local row choices across three tickets. On the sixth ticket a local field adviser resolves a column ambiguity. On the seventh, the owner checks that relation again and the current rows produce a different choice. With no history the same last ticket stops before navigation. No live model or speed comparison is involved.

Use the example above with an existing [DraftRoutine setup](SITE-TRANSFER.md), discover_pages=True and an existing local private directory on macOS or Linux. Persistence requires both consent flags. Keep one directory per owner and policy version. Change domain and directory when application meaning or callback policy changes. Reuse never grants permission to navigate, choose a row or skip review. The shared audit count and remaining field and built-in teacher budgets survive normal restarts. Enforce global billing limits separately.

The worker stages a sealed candidate before the host checks authority and time again. `checkpoint.published` is false before a publication request, true on a confirmed write, or null if the outcome is unknown. `committed` also requires the checks to pass after the receipt. Revocation during the final publication can return `inspect` with a record already stored for the original owner. Inspect the page and journal before any further action.

The POSIX vault keeps encrypted schema, binding and voting evidence with a local key. Treat the directory and any exported trace as sensitive. The default lifetime is one day from creation. Expiration is checked at use, with no scheduled deletion. Incomplete attempts can leave a review marker or an exclusive lock. Inspect actual effects before resetting an idle, matching owner with `await runner.erase_memory()`. Erasure cannot undo actions. Never retry blindly. This interface supports trusted reversible drafts only.

MITNC-1.0
