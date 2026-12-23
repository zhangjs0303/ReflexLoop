# 在浏览器练习，换到 Mac 还能用吗？ / Chromium to AppKit

[English](#english) · [仅看截图操作 / Pixel input](PIXEL-CHECKLIST.md) · [跨端执行接口](../../reflexloop_checklist.py) · [可运行示例](../../checklist_agent.py) · [原生控件](../../macos/ChecklistPreview.swift) · [测试](../../test/test_checklist.py)

代理在四张浏览器草稿上练习，随后关闭 Chromium。桌面端打开两张新单，按钮和行的位置已变化。第二张单还交换了评分与资格两列。系统用已学过的顺序和筛选规则，重新读取当前选项。Mac 端不增加训练样本。

本例使用同一个 Python 进程完成交接。桌面程序在后台创建独立的 AppKit 视图，调用实际 NSButton 的 performClick，并从更新后的 NSTextField 读取结果。它不控制系统鼠标，不要求打开已有应用或授予系统辅助功能权限。目标由我们编写，提供结构化控件状态和独占输入接口。没有测试任意第三方软件的像素识别能力。

## 复现

需要 macOS、Swift 编译器、Node 和 [Python Playwright 环境](../drafts/PYTHON-DRAFT.md)。在仓库根目录运行。保存图像请选用未创建过的目录。演示只操作临时合成草稿。

```sh
python3 tools/cue-choice/checklist_agent.py
python3 tools/cue-choice/checklist_agent.py --capture appkit-views --trace > appkit.json
python3 tools/cue-choice/checklist_agent.py --fault tie
python3 tools/cue-choice/checklist_agent.py --fault interrupt
python3 -m unittest discover -s tools/cue-choice/test -p test_checklist.py -v
```

| 第二张桌面单 | 原生按钮动作 | 最后状态 |
| --- | ---: | --- |
| 正常 | 14 | 七项回执均符合预期。路线中 109 分不可选，选择 94 分 |
| 两个合格承运商并列 88 分 | 7 | 已打开承运商，未选择，返回 ambiguous-choice |
| 进入承运商之前出现复核提示 | 6 | 保留前三项回执，未打开承运商，返回 interrupted |

每张正常桌面单有七次打开栏目、七次选择。四次打开栏目由脚本教师决定。三次打开栏目和七次选行使用本地规则。路线、承运商、包装这三项形成连续六次本地操作。脚本知道源站教学动作和桌面分支顺序，目标程序本身只接收表格、栏目和这一次的动作。没有调用真实模型，没有测量相对速度。

## 如何接入自己的宿主

源端使用 [DraftRoutine 分段模式](../workflows/FRAGMENTS.md)，开启 discover_pages 与 learn_fragments。只在同一所有者的内存会话中交接，不能同时设置 routine_storage。最后一张源站工单必须整单通过，每张表都已得到唯一且经过复核的行规则，还有剩余复用次数。当前支持比较数值或日期的最小值与最大值、布尔筛选和筛选后唯一项。源端不向目标交付历史选中值、源站 URL、DOM 句柄或点击坐标。

```python
async def move_to_preview(runner, preview, record, policy, choose_section):
    # Call inside the initialized source context, after verified practice.
    skill = await runner.take_checklist()
    result = await skill.run(
        preview, record=record, authorize=policy.authorize,
        choose_section=choose_section, permit=policy.permit,
        verify=policy.verify, within_ms=30000,
    )
    return skill, result
```

接入方负责关闭自己创建的浏览器与页面。take_checklist 关闭 ReflexLoop 的源端会话，交接后不能再从同一会话取出第二份。每次开始一张通过身份与初始状态检查的目标单，消耗一次剩余额度。选行额度取所有表中最小的剩余值。每种已完成步骤集合还保留自己的选页计数，达到五次后改问教师。启用新目标不会刷新额度。剩余额度通过 skill.remaining 查看。

宿主必须独占可逆草稿。以下接口均为异步。

- `read()` 返回当前可见状态。字段见下方样例。revision 是随任何变化单调增加的整数，包括内容改动后又复原的情况。clear 只有在当前操作没有遮挡、弹窗或失效条件时才能为真。available 是所有尚未完成的栏目，包含当前打开的一栏。界面未打开表格时 active 为空且 columns、rows 为空列表。done 按操作顺序列出已核对的栏目和选择。
- `press(revision, kind, name, deadline_ns)` 在执行动作的同一临界区校验权限、版本、唯一目标和本机单调时钟截止时间。kind 为 open 或 pick。每次成功动作必须使 revision 恰好增加一并返回 True。不得排队补点。无法保障此条件的宿主不要接入。
- `authorize(record, goal, steps)` 逐单确认身份、目标、字段单位及权限。名称相同不能证明业务相同。原始 authority 回调必须保持有效。若步骤先后也影响权限，应拒绝按已完成集合复用。
- `choose_section(view)` 在本地无法确定下一栏时返回一个完整可用栏目名。默认没有模型连接。此回调不能自行执行输入。
- `permit(view, kind, name)` 每个动作前独立审核，不能把建议当授权。审核之后还要重读整个状态，变化即停。
- `verify(view)` 在末尾核对业务结果。宿主需要独立给出判断。检查回执能确认界面实际选择，无法单独保证业务意图正确。

```json
{"revision": 3, "record": "local-1", "clear": true,
 "available": ["Route", "Carrier"], "done": [], "active": "Route",
 "columns": ["Score", "Eligible"],
 "rows": [["Fast", "109", "false"], ["Standard", "94", "true"]]}
```

列顺序可变，名称、类型、含义必须对应源站。数值、ISO 日期和小写 true / false 用文本表示。栏目、行名均须唯一，不能混用相似的规范化名称。result.events 逐步记录提议来源和事后确认。返回 inspect 可能已有部分动作生效，应检查原现场。执行器会停用，不能据此自动重试或回滚。没有提供全局系统键鼠控制或不可逆提交。

## English

Run the commands above on macOS with Swift, Node and Python Playwright. Four offline browser drafts teach a checklist. The source closes before a private AppKit view receives two new drafts. The same Python process holds the evidence. The desktop fixture rearranges controls, swaps column order and changes values. It uses native NSButton actions and rereads the rendered receipt fields. It never moves the system pointer.

Each successful desktop draft has 14 actions. A script chooses four sections. Three local section choices plus seven local row choices account for the other ten. A tie leaves the carrier choice untouched. An interruption one step earlier prevents opening that section. No live model or speed comparison is involved.

Use take_checklist inside a live memory-only DraftRoutine with discovery, fragment learning and independently verified source rules. Handoff closes that source, carries forward remaining audit allowances and cannot be repeated. The host owns the actual browser lifecycle. Only a trusted, exclusive, reversible draft may implement read and press. Use the JSON example above. The host must atomically recheck the exact revision, current authority, unique target and monotonic deadline before activation. Recheck intent and schema via authorize, every action via permit and completion via verify. The teacher can propose a missing section but cannot dispatch inputs. The target never retrains the source. Stop on any uncertain effect. This example does not establish compatibility with arbitrary third-party desktop apps.

MITNC-1.0
