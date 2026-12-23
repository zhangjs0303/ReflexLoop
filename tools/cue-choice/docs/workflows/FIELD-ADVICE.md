# 只问影响动作的字段 / Ask about one field

[English](#english) · [离线示例](../../agreement_agent.py) · [判定算法](../../reflexloop_agreement.py) · [接入接口](../../reflexloop_routine.py) · [测试](../../test/test_agreement.py)

在 A 站练熟选行规则，关闭 A 站。新站的列名变了。如果知道哪一列代表评分就足以完成选择，能否只查清这个字段，随后继续本地操作？

![三张新工单依次无需询问、询问一个字段、再次核准并改选另一行。下方为接口测试中的候选表头图。](../../samples/field-advice.png)

## 运行示例

按[环境说明](../drafts/PYTHON-DRAFT.md)安装 Node、Python Playwright 和 Chromium，在仓库根目录运行。截图目录需要使用新路径。

```sh
python3 tools/cue-choice/agreement_agent.py --clarify
python3 tools/cue-choice/agreement_agent.py --clarify --trace --capture local-views > trace.json
```

本例在本机拦截生成全部页面。A 站的四次练习由脚本教师操作。新站的表头为 Quote score 和 Handling cost。程序遇到分歧时，只把源字段 Score 和候选表头交给通用的本地词匹配函数。测试宿主独立核准字段含义和每次选择。模型调用为零。

| C 站工单 | 按两个数字列分别选行 | 询问与操作 |
| --- | --- | --- |
| 7005 | 第三行、第三行 | 两者一致，直接申请勾选第三行 |
| 7006 | 第一行、第三行 | 询问 Score 对应哪一列，核准后勾选第一行 |
| 7007 | 第三行、第一行 | 再次核准已记住的字段，重新计算后勾选第三行 |

记忆的是经过核准的字段关系。工单 7006 的分数和选中行不参与下一单决策。即使已知字段，仍需使用当前数据，保留原有审批和回执检查。示例没有测量真实模型的净提速。

## 怎样决定是否值得问

沿用[所有解释都同意](ACTION-AGREEMENT.md)的前提。宿主能保证真实业务含义包含在保持类型的列排列集合内。对于每种可能的排序列与过滤列组合，算出唯一选中行。空集或并列记为停下。

设 f(r, b) 表示使用排序列 r、过滤列 b 时的结果。规则不用某一列时，将那一维视为只有一个选项。

- 所有结果都相同，直接采用共同结果。若都是停下，保持停止。
- 只问排序列能解决问题，当且仅当每个固定 r 下的所有 f(r, b) 都相同。只问过滤列的条件对称。
- 两个条件都不成立时，单次字段询问无法保证解决全部分支。此时不向顾问发送任何内容。某些特定回答也许足够，这个版本只处理事先能保证单问足够的情形。

证明很直接。若同一个 r 对应两种结果，收到这个 r 仍无法区分二者。反过来，每个 r 只有一个结果时，收到 r 就可以查出结果。这个结果也可能是停下。系统不能只保留有利于执行的解释。

[独立枚举测试](../../test/test_agreement.py)遍历两行、两个数值列和两个布尔列的二值小表。对于 256 张表的四种规则方向，共 1,024 个输入，独立枚举完整排列，核对该不该提问、问哪一列、每种有效回答对应的行或停止条件。这是代码正确性检查，无法估计真实页面上此条件出现的比例。

## 如何接入

在[跨站流程](SITE-TRANSFER.md)和[排列授权](ACTION-AGREEMENT.md)基础上，向 DraftRoutine 另外传入 field_advisor。默认关闭。下例中 registry 由接入方提供，应有独立的字段语义依据，例如已核准版本的列定义。仅靠名称相似不能推断单位、极性或业务等价。

```python
from reflexloop_routine import FieldAdvisor, match_field_words

def advisor_for(registry):
    async def verify(url, caption, source, candidate):
        return await registry.same_meaning_and_units(url, caption, source, candidate)
    return FieldAdvisor(propose=match_field_words, verify=verify, max_questions=3)
```

- 自定义异步 propose 只收到源字段名和候选名元组，返回一个完整候选名称或 None。内置 match_field_words 只匹配连续完整的词。Old score 和 New score 同时出现时会弃权。若表头只有「指标甲」「指标乙」且没有其他语义依据，请保留弃权。
- 可将 propose 改为字符串 `"deepseek"`，同时使用[共享教师](DRAFT-TEACHER.md)的 deepseek、allow_screenshots 和 navigate_from_image。程序用未附加到页面的画布重新排出候选标签，提示词包含源字段名。字段请求不截取目标页行数据。表头仍可能包含敏感内容，宿主需要审核每次待发图片及提示词，拒绝不合适的上传。只在可信、独占、无外部副作用的可逆草稿上使用。
- max_questions 限制该顾问对象发起的尝试数，失败、拒绝、超时也消耗一次。DeepSeek 的外发额度与选页和选行共用。只有通过授权、重查当前页面且成功预留额度后才计作外发授权。用户自定义回调的外部成本由接入方统计。
- 每次使用字段关系前，verify 都必须返回 True。只有工单完整通过后才在会话内按目标模板、表题、源字段保留答案。列名、字段组、页面或权限变化会触发复查或停止。上次的答复失效时，不自动重试。若原有同名列与新解释冲突，停止。默认在结束会话时清除关系。可显式启用[跨进程记忆](ROUTINE-RESTART.md)。
- 只有重新计算出的唯一行与原有 Node 规则一致，才会询问 approve。字段答复没有点击权限。整单状态为 inspect 时先检查现场。result.fields.events 记录提问、复用和核准状态，result.agreement 中 alternatives 是核准后剩余的排列数，checks 是缩小范围前已计算的组合数。

## English

Run the offline commands above. The adapter learns on four scripted drafts on A, then processes three on C without opening A again. The first has one common outcome. The second asks which header means Score. The third rechecks the field and picks a different row. The built-in word matcher makes a proposal and an independent fixture policy verifies it. No model was used for this walkthrough.

For each possible rank column and filter column, compute the winning row or a stop. Ask for a rank column only if fixing any rank column always determines a single outcome across filters. The symmetric test applies to the filter. A constant result needs no question. If neither question suffices, abstain. Even a verified answer may resolve to a stop.

Pass a FieldAdvisor to DraftRoutine alongside permit_transfer and permit_permutations. The async proposer receives only a source name and candidate names. Its answer must be independently verified on every use. Successful workflows retain the field relation per destination template, caption and source field. Row choice, live authorization and receipts remain mandatory. [Cross-process memory](ROUTINE-RESTART.md) is opt-in.

The optional DeepSeek proposer uses a rendered list of candidate labels and the shared image budget. Enable it explicitly with `propose="deepseek"`, DeepSeekTarget, approved screen access and visual menu navigation. Inspect the exact image and prompt before authorizing upload. Header names themselves may be sensitive. [Offline CLI tests](../../test/test_menu_teacher.py) replace the model and check the grant path. They do not measure accuracy or speed.

MITNC-1.0
