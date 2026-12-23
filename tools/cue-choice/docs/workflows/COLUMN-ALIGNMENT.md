# 同一张工单，两套表头 / Match renamed columns

[English](#english) · [默认迁移](SITE-TRANSFER.md) · [示例](../../transfer_agent.py) · [对照算法](../../reflexloop_columns.py) · [端到端测试](../../test/test_site_transfer.py)

在 A 站做过四张报价草稿。B 站把 Score 改成了「评分」，调换了列和行的顺序。只凭这个字段是数字，能确定它代表评分吗？成本也是数字。

## 跑一次

按 [环境说明](../drafts/PYTHON-DRAFT.md) 安装依赖。在仓库根目录运行以下离线示例。

```sh
python3 tools/cue-choice/transfer_agent.py --renamed
python3 tools/cue-choice/transfer_agent.py --renamed --trace
```

| 工单 | 可用信息 | 实际操作 |
| --- | --- | --- |
| A 前四单 | 脚本教师选页和选行 | 依次处理路线、承运商、包装三张表 |
| B 第五单 | 额外打开 A 的同号工单，只读对照三张表 | B 上勾选三次，回到汇总页核对。A 上没有勾选 |
| B 第六单 | A 已关闭。行名和分数都变了，四行变三行 | 在 B 当前数据上重新计算三次选择，再核对汇总 |

例如第五单路线表里，30 分的方案不可选，系统选了 28 分。第六单换成 31 分不可选，系统选了 29 分。这两单均未请脚本教师选页或选行。第一单在新站有额外读页面和授权成本。示例用合成 HTML、真实无头 Chromium 和脚本教师，未测模型提速。

![左边是 A 站只读的参考表，中间是 B 站同一工单的选项，右边是关闭 A 站后处理的新工单。](../../samples/column-alignment.png)

## 怎样确定对应关系

1. 用表内唯一行名对齐两个视图。要求同一组行，至少三行。复选框和行名列由页面结构识别。
2. 按相同的行名顺序取每一列的完整值序列。每个目标列在源表必须恰有一个完全相同的序列，所有列一一对应。改名的数据列至少要出现两个不同的值。两列相同、行名重复、用旧字段名表示其他内容都拒绝。列的取值分布相同也不够，值必须逐行一致。
3. 宿主确认字段含义、单位和权限。哪怕 Score 和 Cost 在一张表里逐行相等，宿主仍应否决这种解释。没有可信业务依据时关闭此功能。
4. 查找规则时使用源列名。审批回调、控件激活和最终核验始终使用目标站的实际数据。整单通过后按目标模板和表题记住列名对应关系。对照模块不保存两边的原始行或截图。退出会话清空对应关系。

## 接入

在[原有 DraftRoutine](SITE-TRANSFER.md) 的参数里同时传入以下两个异步回调。原来的 permit_transfer、permit_navigation、permit_step、approve 和 verify_complete 仍然必须通过。

```python
def paired_views(owner):
    async def reference_page(src, dest, caption):
        if await owner.same_record_and_scope(src, dest, caption) is not True:
            return None
        return await owner.open_read_only(src)

    async def permit_columns(src, dest, caption, pairs):
        # (target name, source name), label and checkbox first.
        return await owner.same_meaning_and_units(src, dest, caption, pairs)

    return dict(reference_page=reference_page, permit_columns=permit_columns)
```

- owner 是接入方已有的可信策略。上面的三个方法是接口示意。[完整可运行代码](../../transfer_agent.py) 使用已知同源数据的双语测试页面作为授权依据。生产环境不可照抄示例的放行条件。
- 当前要求两站工单号、表题、配对时的行名和数据格式相同。宿主负责在独立受控页面里打开并管理参考视图，保持页面可见、稳定并能读到焦点，限制网络与重定向，操作结束后关闭参考页。不要抢占用户正在使用的桌面。没有独立参考页就使用严格模式。
- 首次遇到新表头时，系统读取参考页和目标页的实际表格。授权后重新读取参考页并检查目标文档有没有变化。每次 approve 收到目标站的行和 mapping.transferURL。改名时 mapping.sourceColumns 给出目标名到源名的配对。可以随时否决。字段含义变化但可见信号没变时，需要宿主主动撤销授权。
- 结果中 columns.compared 和 columns.reused 分别表示本单成功对照和沿用对应关系的表数。两者均不等于完成数，请同时检查 status 和 completed。后续换表头、换类型、值并列或权限失效会停下。若收到 inspect，请核对已发生的跳转和勾选，勿自动续点。

## English

Run the commands above after installing Node, Chromium and Python Playwright. The offline example uses four scripted practice records on A. On the next ticket B has Chinese headers and different row and column orders. A separate read-only view of that same ticket on A supplies three comparisons. Close A and the next ticket on B still works with new rows and scores. Neither B ticket asks the teacher for a decision. The extra reads on the first one cost time. There is no live-model speed measurement.

Both callbacks above are optional as a pair. Keep all [site transfer](SITE-TRANSFER.md) guards in place. The host must verify the identity of both records and open and close a separate, trusted, visible read-only source page. The adapter checks the exact URL and caption. It joins at least three rows by unique labels and requires a unique exact match for every vector of cell values. A renamed data column must vary. Ambiguity, missing rows, conflicting names or a changed view stop the operation. Only use this for reversible drafts with matching units and semantics.

The proposed pairs are (target, source), starting with label and checkbox. An independent host policy must confirm their meaning. Matching numbers cannot distinguish score from cost. Each row approval still sees the target data, URL and mapping.sourceColumns. A completed ticket pins names per destination and table for this session. A new header change stops reuse. Check status and completed before interpreting columns.compared or columns.reused. On inspect, review prior actions before any retry.

MITNC-1.0
