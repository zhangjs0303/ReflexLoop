# 用已核对的数字读新组合 / Read new numbers from familiar parts

[English](#english) · [Python 接入](PYTHON-SCREEN-ROWS.md) · [JavaScript 接入](SCREEN-ROWS.md) · [读取器](../../sheet-parts.cjs) · [测试](../../test/sheet-parts.test.cjs)

一张表每天换数字，字体和位置保持稳定。代理能否读出以前没有见过的整数或日期？这个可选读取器在相同列里寻找完整匹配的左右两段，先预测、再对照 OCR。默认关闭，仅用于授权的可撤销预览。

## 两个数位怎样组合

假设屏幕里的 11、12 和 21 都通过了 OCR 与操作验收。新图左半段与 21 一样，右半段与 12 一样。还要检查 11 的左半段与 12 相同，右半段与 21 相同。三个旧图和一个新图就形成两行两列的对应关系。

| | 右边第一种 | 右边第二种 |
| --- | --- | --- |
| 左边第一种 | 11 | 12 |
| 左边第二种 | 21 | 新图，预测 22 |

程序从旧文字比较出两个变化。11 变 21 只改了第一位，11 变 12 只改了第二位。两者按左右顺序组合得到 22。首次预测仍由整表 OCR 复核，只有该请求通过验收才记下这次核对。

改天出现 23，若另有 13，就有两组依据。第一组用 11、13、21，第二组用 12、13、22。两组得到相同读数且数位相同，才有机会省掉 OCR。两组可以共享旧图，不能当成独立统计样本。

## 什么时候停下

- 每段按空白竖列切分，记录所有有墨迹的竖条的像素摘要、相对横坐标、高度、底色和列号。一个竖条可以含多个粘在一起的字符。拼接必须覆盖整格，包括分隔符。切分有歧义或像素陌生时回到整表 OCR。
- 仅处理数值列中的规范整数和 ISO 日期。新组合须与已核对的列、位数格式、两个变化位置、高度及底色一致。表头、行名和布尔值仍须整格匹配或 OCR。最终仍检查日期有效性、类型和名称唯一性。
- 未接受的步骤不训练。组合结果不写入整格缓存，也不能成为下一组的参考。累计四次通过验收的组合读取后，下一次符合条件的读表必须重做 OCR。有预测与 OCR 冲突时停止并清空本次会话的读表记忆。系统性的 OCR 误读仍可能通过核对。
- 每个读取器保留最多 128 个有来源的数字示例和 64 个已核对的格式记录。只处理最多 640 × 128 像素、2–16 个竖条的单元格。整页候选比对有上限。超出能力时交给 OCR。请在来源、账号或渲染约定变化时创建新会话。

## 复现

从仓库根目录启动，依赖与 [双屏示例](PYTHON-SCREEN-ROWS.md) 一致。两条命令都不插入模拟等待。命令行回放使用脚本教师、Apple Vision 和隔离 Chromium。仅需 Node 即可运行最后一条的确定性测试。

```sh
python3 tools/cue-choice/row_practice.py --screen
python3 tools/cue-choice/row_practice.py --screen --reuse-parts
node --test tools/cue-choice/test/sheet-parts.test.cjs
```

Python 在 ScreenSource 中设 `reuse_cells=True, reuse_parts=True`。JavaScript 在 createScreenRows 或 createSheetReader 中设 `reuseCells: true, reuseParts: true`。两项须同时启用。无需指定数字位置、词典或答案。

加 `--trace` 查看 `result.sheet.parts`。composed 表示本次直接组合读取的格数，checked 表示经整表 OCR 核对的预测数，audit 标明是否触发定期复查。hits 仍只数整格命中。比较 parseMs 和 delivery.totalMs 时要分开看，读表和目标面板观察可能重叠。

## English

Use this opt-in reader for authorized reversible previews with a stable numeric layout. The default is whole-cell reuse. Enable both reuse_cells and reuse_parts on Python ScreenSource or both reuseCells and reuseParts on JavaScript createScreenRows or createSheetReader. Run the two Python commands above on macOS with the same setup as the two-view walkthrough. The independent Node tests need no OCR service.

Suppose 11, 12 and 21 have been read by OCR and accepted. A new image has the left part of 21 and the right part of 12. The remaining halves must also match the 11 image. Changing 11 to 21 and 11 to 12 affects a single digit each, in left-to-right order. The resulting prediction is 22. OCR checks the first prediction. After acceptance, 13 can help read 23 with two supporting triples, (11, 13, 21) and (12, 13, 22). They may share evidence.

The reader splits on blank vertical gaps. Every occupied strip is matched by a digest including exact pixels, relative horizontal offset, column, height and background. No per-character segmentation or dictionary is required. The two digit positions, format, column, height and background must have a previous accepted shadow check. Only canonical integers and ISO dates qualify. Labels, headers and Booleans still require complete matches or OCR. Date validity, types and unique names remain mandatory.

Each reader keeps up to 128 numeric examples and 64 checked formats. Eligible crops have 2–16 strips and fit within 640 × 128 pixels. Unknown cells, conflicting interpretations and exhausted search budgets require OCR. Composite results never train the reference store. After four accepted composite reads the next eligible read requires OCR. A contradiction stops the request and clears the reader memory. A systematic OCR error can survive these checks. Start a new session on a change of owner, source or rendering conventions.

With --trace, result.sheet.parts.composed counts cells read by composition, checked counts predictions checked by full OCR, and audit indicates a periodic review. Whole-cell hits exclude compositions. Inspect parseMs separately from delivery.totalMs because source work and destination observation can overlap.

License · MITNC-1.0
