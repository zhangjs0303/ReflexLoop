# 同一份工作，顺序总变，能学到什么？ / Learn the stable middle

[English](#english) · [迁移到原生控件 / AppKit handoff](../desktop/NATIVE-CHECKLIST.md) · [独立 Python 核心](../../reflexloop_fragments.py) · [浏览器示例](../../fragment_agent.py) · [测试](../../test/test_fragments.py)

一张配送工单要做七次选择。有人先核对物品，有人先核对收件地址。两项都做完后，大家总是依次选路线、承运商和包装。最后两步又可能换顺序。

这时只记一整条操作顺序很难积累证据。开启 `learn_fragments=True` 后，代理会分别记住每种进度下教师接着做了什么。它自己找到稳定的中段。进入分支时，下一个页面仍由教师选择。宿主无需标出中段的起止位置。

## 离线复现

准备 [Python、Node 与 Chromium](../drafts/PYTHON-DRAFT.md)，在仓库根目录运行。第二条命令要求 macOS 或 Linux 上的私有临时目录。截图目录须为新路径。

```sh
python3 tools/cue-choice/fragment_agent.py
python3 tools/cue-choice/fragment_agent.py --restart --capture local-views --trace > local-trace.json
python3 -m unittest discover -s tools/cue-choice/test -p test_fragments.py -v
```

两组都在本机 Chromium 使用相同的六张合成工单，都能学会选行。两组使用相同的脚本教师，它知道测试顺序并根据控件位置返回图内点。学习器只能看到当次教师已做的选择。脚本对比逐次导航、页面请求、选中行、权限询问和回执。开启 restart 后，每单换一个 DraftRoutine 和 Node 子进程，浏览器与 Python 进程仍在。

| 工单 | 整条顺序模式询问教师 | 分段模式询问教师 | 本地选择下一页 |
| --- | ---: | ---: | --- |
| 7001–7003 | 每单 14 | 每单 14 | 尚在学习 |
| 7004 | 14 | 11 | 路线、承运商、包装 |
| 7005–7006 | 每单 7 | 每单 4 | 路线、承运商、包装 |
| 合计 | 70 | 61 | 共节省 9 次选页询问 |

每次询问计一次选页或选行提议。最后两单均少问 3/7，整个批次少问 9/70。两组都执行 90 次页面操作，包含 42 次勾选和 48 次链接激活。没有调用真实模型。数字只反映该脚本轨迹上的询问次数，无法估算净耗时、模型费用或正确率。

## 实际接入

对已使用[自动页面发现](DISCOVER-PAGES.md)的可逆草稿，保留现有权限和验收回调。将下例中的 options 设为现有参数字典。使用逐步规划 next_step 或看图选页 navigate_from_image。一次性返回整条路线的 plan 无法节省其中单独一次调用。

```python
from reflexloop_routine import DraftRoutine

async def process(options, jobs):
    async with DraftRoutine(**options, learn_fragments=True) as agent:
        async for page, key in jobs:
            result = await agent.run(page, record_id=key, reuse=True)
            yield result
            if result["status"] != "done":
                break
```

1. 把已经完成的步骤集合记作 S。只能在同一账户、目标和业务语义内复用。宿主必须确认允许按集合归并进度，并在每次导航前独立确认下一步合法。如果先后关系、金额、审批状态或其他隐藏状态可能改变权限，必须在 permit_navigation 拦截，或关闭这个模式。
2. 系统只在整单验收通过后提交记录。每个 S 单独保存教师选择的下一节和该节表格数据的指纹。行名、工单号和屏幕坐标不计作内容变化。三个不同表格指纹支持同一个下一节后，才可本地提议。三次是工程阈值，不提供统计保证。
3. 一旦在同一 S 见过两种不同的教师选择，本条记录变为 branch，后续交还教师。另一个进度仍可复用。对未曾出现过的新分支，历史一致无法预警。每次本地提议都要重新定位和申请权限。拒绝、弹窗、回执异常时停止并检查实际操作。
4. 本地选页不会给自己投票。每条转移连续用满五次后，该处回到教师。新鲜且一致的教师样本可以恢复它，重复最近保留的三个样本不能恢复。可用 reuse=False 主动让教师重走。没有启用分段模式时，原来的整条顺序策略保持不变。
5. result.fragments 记录每步的候选来源、复用前的状态和计数。local 表示本地提议。实际执行要看 visited、steps、witnessed 和最终 status。混合顺序不会作为新的整条教师示范，也不能单独授权跨站迁移。可启用[跨进程记忆](ROUTINE-RESTART.md)，切换学习模式时请用独立目录。

## 脱离浏览器

`reflexloop_fragments.py` 只依赖 Python 标准库。它支持 2 到 8 个不重复步骤，一次任务恰好完成每个步骤一次。对于 n 个步骤，最多记录 2ⁿ−1 个未完成集合。接入桌面代理时，按账号和目标隔离实例，由调用方负责权限、操作和验收。

```python
from hashlib import sha256
from reflexloop_fragments import FragmentMemory

memory = FragmentMemory(["A", "B", "C", "D"])
for i, order in enumerate(["ABCD", "BACD", "ABCD"]):
    # Synthetic, distinct section values stand in for verified observations.
    fingerprints = {name: sha256(f"{name}-{i}".encode()).digest() for name in order}
    memory.commit(order, [False] * 4, fingerprints)

assert memory.lookup([])[1] == "branch"
assert memory.lookup(["B", "A"])[0] == "C"
```

真实接入时，将完整验收过的顺序、每步是否本地选择和当前数据指纹传给 commit。对照 `lookup(done)` 取得建议，再独立审查合法性。核心不持有点击权限。程序无法从任意画面自动识别任务边界或推断业务含义。

## English

The item and address checks may swap, as may the last two sections. The middle three page choices stay the same. Enable `learn_fragments=True` in an existing discovered DraftRoutine with next_step or visual navigation. The adapter learns transitions from the set of completed sections. It switches back to the teacher at known forks. This requires an owner who can authorize the exact next page before activation and who accepts grouping by completed set. Unseen branches can still surprise the learner.

A proposed successor needs three distinct table fingerprints from successfully verified teacher visits. Local transitions spend a five-use allowance and never serve as their own demonstrations. A conflicting teacher successor disables that context. Repeated evidence from the retained window cannot renew the allowance. A mixed route does not teach a complete transfer plan.

Run the commands above to reproduce the paired offline fixture. Both modes learn row selection and perform the same 90 browser actions each. Across six tickets, scripted requests fall from 70 to 61. On each of the final two, they fall from seven to four. The teacher uses fixture knowledge and browser geometry. These counts do not measure live model speed or cost.

The standalone Python example above has no browser dependency. Supply a separate FragmentMemory for each owner and goal. Commit only independently verified complete checklists with 2–8 distinct steps. Recheck every suggested action in the host. Use the integration tests to inspect permission denial, ambiguous progress, restarts and the offline Harness bridge.

MITNC-1.0
