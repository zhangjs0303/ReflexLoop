# 字段认不全，动作也可能确定 / Action agreement

[English](#english) · [离线示例](../../agreement_agent.py) · [判据](../../reflexloop_agreement.py) · [枚举核对](../../test/test_agreement.py) · [浏览器测试](../../test/test_site_transfer.py)

代理在 A 站学会从可选方案里挑评分最高的。关闭 A 站，新站把两列数字改名成了「指标甲」和「指标乙」。业务方确认其中一列仍是评分，评分方向没变，但没有提供哪列对应哪列。

**如果两种解释都唯一选中同一行，这一行就能提交给宿主审批。** 下一张表重新判断。一次选择没有教会系统哪个名字表示评分。

![同一份工单，第一行的乙值依次为 7、4、3。只有在两个数字列都唯一选中第一行时才勾选。](../../samples/action-agreement.png)

## 本机运行

按 [Python 环境说明](../drafts/PYTHON-DRAFT.md) 安装依赖。从仓库根目录运行。截图参数使用还不存在的目录，避免覆盖原始记录。

```sh
python3 tools/cue-choice/agreement_agent.py
python3 tools/cue-choice/agreement_agent.py --trace --capture split-views > split.json
python3 tools/cue-choice/agreement_agent.py --ending half-tie --trace --capture tie-views > tie.json
```

前四单是 A 站的合成报价草稿，脚本教师逐次操作真实浏览器。B、C 各换成一份新工单。开始下一单前已关闭旧页面。B、C 各完成三次选页、三次勾选和一次回到汇总页，未调用教师。最后在一份干净的 C 站副本里改一格数字，验证停止条件。例子完全离线，页面由测试程序生成，执行依赖原生 HTML 表格。模型调用为零，不能用来估算线上提速或真实任务覆盖率。

| 方案 | 可选 | 指标甲 | 指标乙 |
| --- | --- | --- | --- |
| 第一行 | 是 | 29 | 7、4 或 3 |
| 第二行 | 否 | 31 | 11 |
| 第三行 | 是 | 28 | 4 |

最高分对应的行取决于哪一列是评分。第一行的乙为 7 时，两列都支持第一行。乙为 4 时，乙列并列，返回 `agreement-undefined`。乙为 3 时，两列各选一行，返回 `agreement-disputed`。后两种情况都已进入路线页，未申请行审批或勾选，因此整单状态是 `inspect`。宿主检查现场后再决定如何继续，工具不会自行重试。

默认出现分歧就停下。若单个字段足以解决分歧，可以另行启用[单字段询问](FIELD-ADVICE.md)。The optional [field advisor](FIELD-ADVICE.md) may clarify a single header before the decision.

## 什么时候可以用

- 若能确认同名字段含义一致，用[默认模式](SITE-TRANSFER.md)。
- 若可以打开两个站点的同一份工单，用[只读对照](COLUMN-ALIGNMENT.md)。
- 若只能确认存在一个保持字段类型、单位、取值方向和任务语义的一一对应关系，用本页的判据。保留全部同类型排列，包括同名字段之间的交换。
- 若正确关系可能落在候选集外，例如评分已删除、可选标志语义反转、数值需跨列运算，停用该模式。仅凭列数和数据类型无法确认业务前提。

## 为什么可以少算

记所有同类型字段的一一对应为集合 Π。在当前表上用对应关系 π 解释 A 学到的规则，得到所选行 f(π)。并列、空集合或没有唯一答案记为 ⊥。

只有存在某行 r，使每个 π 都满足 f(π) = r 且 r ≠ ⊥，才可以申请本地操作。理由很短。若真实对应 π* 属于 Π，把 π* 代入上式，便得到 f(π*) = r。反过来，若两种可能解释选出不同的行，那任何固定选择至少会与其中一种矛盾。这个保证以源规则正确、真实对应在集合内、观测准确为前提。

本例规则最多访问一个数值或日期列以及一个布尔列。它们类型不同，任意一对候选列都可以把剩余同类型字段配完，剩余列不会改变该规则的选择。于是有 p 个候选排序列和 q 个候选布尔列时，只需检查 p × q 次。规则不使用哪一类列，就把那一项按 1 计。八个数字列共有 40,320 种排列，单列最大值只需检查八列。这个简化不适用于读取多个同类型字段的未知程序。

[单元测试](../../test/test_agreement.py) 在两行、两数字列、两布尔列的二值小表上遍历 256 个输入，分别核对最大值、最小值和两种布尔过滤方向，共 1,024 个判定。参考实现显式遍历两类列的全部排列。另测日期、只取唯一项、异常数值和并列。这里的数量是程序正确性检查次数。

## 接入自己的代理

保持[跨站流程](SITE-TRANSFER.md)的独立页面、导航、行和结果审批。在 DraftRoutine 初始化时额外传入异步函数 `permit_permutations`，与 `reference_page` 和 `permit_columns` 互斥。宿主需要从可信的业务来源判断两个页面是否满足前提。例如一个已知版本的同款服务换了本地化表头。下面的 registry 表示接入方的业务策略。

```python
async def permit_permutations(source_template, target_url, caption, groups):
    return await registry.confirm_schema_family(
        source_template, target_url, caption, groups
    )
```

1. 该回调收到源模板、目标页完整 URL、表题和不可变的分组。每组依次是类型、源列名集合、目标列名集合。回调必须明确返回 True。没有行值、获胜行或可执行代码。对照过程不打开 A 的页面。
2. 在批准前，Python 按所有可能解释检查选择，Node 再用原有记忆和其中一种排列独立复算。两边不一致会在行审批前停止。内部计算用的一种排列不会作为识别结果交给用户或记入站点绑定。
3. `approve` 收到目标站原始列名、实际行、`mapping["transferURL"]` 和 `mapping["columnGroups"]`。它必须独立批准这一次选择。原有的画面检查、激活期限、复核计数和汇总页校验继续有效。仅限可信、可撤销的草稿。
4. 每张通过一致性与分组授权的表在 `result["agreement"]` 中列出理论排列数 alternatives 和实际判定次数 checks。是否执行以 steps、completed、status 及现场为准。目标站无法增加训练样本，也不会在不确定时自动上传数据。

## English

After a scripted teacher practices on A, the host closes it. B and C provide fresh drafts with renamed fields. The owner can certify that the original meaning survives under some type-preserving permutation, without identifying which one. For each table, require every such permutation to select the same unique row. One tie, empty result or disagreement stops the operation. No target example is used to train the rule. This offline demo does not measure model latency.

Use the commands above. The last visit is a fresh copy of C with one changed cell. The standard run shows a conflict and the half-tie run shows one tied interpretation. In either case the adapter has navigated but has requested no row approval. Inspect the partial workflow before proceeding.

Opt into `permit_permutations` only with [site transfer](SITE-TRANSFER.md), without the paired-view callbacks. The host confirms the allowed family of schemas for each table. Do not infer unchanged meaning from matching types. A removed score field, inverted flag or different units can invalidate the premise. The original owner approval still sees the live target values and columnGroups. No specific field translation is certified or cached.

The current rule reads at most one rank column and one flag of a different type. Each possible pair can be extended to a full typed bijection, and the other fields cannot affect its choice. Thus the number of decisions is the product of the relevant group sizes, even when there are factorially many permutations. This shortcut depends on that restricted rule language.

MITNC-1.0
