# 第一次就在桌面做 / Practice directly on desktop

[English](#english) · [局部识别 / Receipt OCR](../workflows/INCREMENTAL-MENU.md) · [纯 Python 学习器](../../reflexloop_practice.py) · [示例](../../desktop_practice.py) · [接入 Harness](PIXEL-HARNESS.md) · [测试](../../test/test_desktop_practice.py)

从第一张空白草稿开始，教师负责不熟悉的选择。ReflexLoop 先看它打开哪一栏，再看它从当前表格选了哪一行。两个动作分别学习。每次候选规则开始单独预测时，先记下本地答案，仍由教师决定实际点击。只有整单通过独立验收，才更新经验。

## 本机运行

macOS 需要 Python 3.10+、Swift 编译器和 Pillow。离线示例直接用 Apple Vision 读私有 AppKit 画面，按截图坐标触发原生按钮。无需 Chromium、Playwright、Node、系统鼠标或模型账号。

```sh
python3 -m pip install Pillow==12.1.0
python3 tools/cue-choice/desktop_practice.py
python3 tools/cue-choice/desktop_practice.py --trace --capture new-frames > desktop.json
python3 tools/cue-choice/desktop_practice.py --fault tie
python3 tools/cue-choice/desktop_practice.py --fault interrupt
python3 -IB -m unittest discover -s tools/cue-choice/test -p test_desktop_practice.py -v
```

截图目录必须尚不存在。示例用离线脚本扮演教师，脚本知道栏目顺序，选行只读当前识别出的表格。整单验收器在停止输入并锁住控件后，才读取原生记录，逐字段核对画面，并用原始题目复算答案。此处的界面、验收器和教师均为合成环境专用。真实软件需自行提供授权、独占输入和业务验收。

| 单号 | 教师请求 | 本地决定 | 发生了什么 |
| --- | ---: | ---: | --- |
| 1、2 | 每张 14 | 0 | 换输入、标签和位置，排除碰巧选中同名或同行 |
| 3 | 14 | 0 | 七次选行先预测，再询问教师 |
| 4 | 11 | 3 | 重用中间三个开栏动作，再核对七次选行 |
| 5、6 | 每张 4 | 每张 10 | 七次选行交给本地，四次栏目分支继续问教师 |

合计 84 次输入、61 次脚本请求。若完全逐动作请求，按定义需 84 次。这个差额是接口调用数，无法换算成真实速度。并列和打断两条故障路径分别在七次和六次点击后停手，保留前五张的经验，当前会话停止使用。

## 怎么知道规则值得复用？

- 每一栏单独保留与历史相容的解释。包括固定标签、固定位置、符合布尔条件的唯一项，以及按整数或日期选最大或最小值，可先按一列布尔值过滤。只有内容规则能执行。解释相互冲突时继续问教师。候选耗尽的栏目只能询问教师。
- 栏目规则收敛到一个后，后面两份不同数据都要先预测再对照，两个选择的名字和位置也必须不同。看过的表格改标题、改编号或交换列序不会增加独立数据计数。多个并列最高项或筛选结果为空时，已接管的规则停手。
- 打开哪一栏按已完成栏目集合记忆。同一集合下，三份不同表格数据对应相同的下一栏才可复用。见过不同分支就交还教师。只适合完成顺序不会改变剩余操作权限的流程。
- 每条本地规则连续使用五次后要重新询问教师。自己的选择不能增加教师样本。重新审核需要新数据。每个会话最多开始 256 张单，同一单号不得重复提交。经验仅驻留在内存中，包含规则、字段名、栏目名和证据摘要。不要把摘要当作匿名化保证。
- 程序遇到未确认的输入结果、撤权、整单审核失败或取消就停止使用该会话。异常发生在已尝试输入之后，需先检查已发生的操作。只核对回执文字无法保证业务正确。

## 自己接入

普通宿主只需 [Checklist 接口](NATIVE-CHECKLIST.md)。桌面截图适配器见 [PixelChecklist](PIXEL-CHECKLIST.md)。下方 policy 代表宿主，authority 是同步函数，返回包含所有者、界面家族和流程版本的稳定非敏感标识。其余回调均为异步。review 在最后一次读图后收到不可变的终态和依次打开的表格，可封存输入再独立验收。只有显式返回 True 才能提交。

```python
from reflexloop_practice import DesktopPractice

def start(policy):
    return DesktopPractice(goal=policy.goal, steps=policy.steps,
                           authority=policy.authority,
                           review=policy.review_completed_record,
                           reversible_draft=True)

async def process(memory, surface, key, policy, teacher):
    return await memory.run(
        surface, record=key, authorize=policy.authorize,
        choose_section=teacher.section, choose_row=teacher.row,
        permit=policy.permit, verify=policy.verify,
    )
```

每单重建 surface，保留 memory。要通过真实 DeepSeek Harness 决策，按[授权与额度说明](PIXEL-HARNESS.md)创建一个共享 target，调用下方函数替代上面的 process。该路径另需 Node 和本机已配置的 Harness。授权后会向服务提供方发送图片与任务文字，可能产生费用。真实任务指令必须足以说明业务约束。演示脚本的私有顺序不会发送给模型。

```python
from reflexloop_pixel_harness import run_pixels

async def process_with_harness(memory, surface, key, policy, target):
    return await run_pixels(
        surface, skill=memory, target=target, record=key,
        goal=policy.goal, steps=policy.steps, authority=policy.authority,
        authorize=policy.authorize, permit=policy.permit, verify=policy.verify,
    )
```

输出中 shadow 是调用教师前的本地预测和教师回复，practice 是通过整单验收后累计的经验。steps 是栏目名到 (完整行指令, True) 的字典。目标、单位或业务语义改变时重新建立会话。

## 已知的两次失败

在同一套回归图上调试时，第一次停在第三张单的最终回执。旧标题 Pickup 被识别为低置信度的 ickep。示例开启可选的 reuse_receipt_titles，要求连续两帧原始满置信读数与重叠位置一致，原位置及边缘 RGB 像素完全相同，且弱框唯一匹配。借用的结果不会延续证据。这个选项默认关闭，不能用来补按钮、数值、缺失的框或新回执。

第二次停在第四张单末尾。页首两个框重叠七像素，交叠区域全白。现在只允许页首文字共享很窄的纯白空隙，仍逐字核对标题。上述数据参与了调试，属于回归用例。高置信度误读或未支持的界面仍可能导致错误。

## English

Run the commands above on macOS with Swift, Python 3.10+ and Pillow. The offline example starts with empty memory, uses local Vision OCR and activates buttons on a private AppKit view. No browser or hosted inference is required. A scripted teacher knows the section order and sorts the recognized rows. A separate fixture audit seals input, checks every recorded view against the native transcript and recomputes the expected choices before memory changes.

Each of six drafts has 14 actions. Teacher requests were 14, 14, 14, 11, 4 and 4. Three learned section transitions became available on draft four. Seven row choices became available on draft five after two forward checks against the scripted teacher. These counts include practice. They do not establish live model accuracy, latency or break-even.

Reuse a DesktopPractice instance within one owner, surface family and task version. Supply a fresh surface per record. The synchronous authority callback returns a stable nonsecret identity. The async review callback receives the final view and ordered table views after the last read. It must independently verify the business result. A partially executed failed record retires the session without committing that record. Inspect effects before any recovery. Use the integration snippets above for an existing teacher or an explicitly authorized DeepSeekTarget. The latter requires Node and the configured local Harness and can incur charges. No local forecast is included in the request.

The learner checks numeric and date extrema, optional boolean filters and a unique flag match. Fixed labels and positions compete but cannot act. Distinct inputs and two subsequent matching predictions with different slots and labels are required. Stable next sections require three different examples per completed set. Alternative branches stay with the teacher. Local actions never teach themselves. After five uses the rule needs a teacher audit. Keep sessions within 256 records. No persistent storage is used.

Two failures on these development fixtures exposed a weak receipt title and overlapping page-heading boxes. The demo opts into exact RGB patch checks for previously confirmed static receipt headings only. Narrow overlaps on the page heading require pure white space. These are regression checks on known synthetic layouts. Confident OCR errors and semantic changes can still escape detection.
