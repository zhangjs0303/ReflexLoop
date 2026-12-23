# 回到菜单，只识别新增回执 / Read only the new receipt

[English](#english) · [从桌面开始练习](../desktop/DESKTOP-PRACTICE.md) · [视觉适配器](../../reflexloop_pixels.py) · [菜单核对](../../reflexloop_menu.py) · [测试](../../test/test_returning_menu.py)

第六张草稿选完 Route 6.4，菜单上多了一张两行回执，原来几个按钮上移了。新版本重找每个按钮所在的行，只把新增回执交给 OCR。下一次打开表格，仍然整屏识别新分数和资格。两项优化独立可选，默认都关闭。

## 本机复现

在项目根目录运行。需要 macOS、Swift、Python 3.10+ 和 Pillow。示例只操作离屏 AppKit 控件，脚本教师离线作答。使用不同输出路径可保留多次记录。

```sh
python3 -m pip install Pillow==12.1.0
python3 tools/cue-choice/desktop_practice.py --trace > standard.json
python3 tools/cue-choice/desktop_practice.py --trace --incremental-menu --compare-image > updated.json
python3 tools/cue-choice/desktop_practice.py --incremental-menu --compare-image --fault tie
python3 tools/cue-choice/desktop_practice.py --incremental-menu --compare-image --fault interrupt
python3 -IB -m unittest discover -s tools/cue-choice/test -p test_returning_menu.py -v
```

- `--incremental-menu` 首屏完整识别，记住同一张草稿内的标题和每个按钮所在的整条 RGB 像素带。返回时按预期顺序重新匹配，旧回执必须保持原样。新内容限于右侧白底上新增的两行，文字须与刚才的选择一致。完成全部检查后才更新缓存。首屏没有足够的空白分隔或按钮条带重复时保持全图识别。启用后遇到旧内容变化、可疑新文字或识别失败，停止当前会话。
- `--compare-image` 仅供示例的单一截图客户端使用。每次复核仍重新渲染。仅当版本相同，位图格式一致，且逐行比较的原始像素完全一致时，才复用上一次 PNG。点击和封存都会清除原始位图。宿主仍按版本、时限和当前位置命中控件。
- `records[].menuReads` 包含裁图左上角、宽高、扫描序号及核对结果，单位为截图像素。`timing.ocrPixels` 包括重试。`pngBytes` 只计通过管道传入的 PNG 文件字节，未计 Base64、协议和 OCR 内部通信。`elapsedNs` 从加载草稿后到封存、核对完成，含实际触发的 OCR 冷启动、裁图与比对，未含编译和草稿进程启动。另加 `--capture 新目录` 会把保存截图的时间也算进去。

## 一次离线回归

同一台 Mac 先跑默认模式，再同时启用两个选项。每种模式都从空记忆开始，连续完成相同的六张草稿。每种模式累计 180 次新渲染、90 个不同画面，含一次重试共 91 次 OCR。两版均有 61 次脚本教师请求，选择、提问时机和原生状态记录一致。84 次点击中 28 次坐标不同，最大偏移约 4.12 像素，均在对应按钮内。

| 六单合计 | 默认 | 两项开启 |
| --- | ---: | ---: |
| 局部识别次数 | 0 | 42 |
| OCR 输入像素 | 154,044,800 | 83,764,114 |
| 传入 PNG 字节 | 12,674,718 | 6,337,359 |
| 单内累计秒数 | 9.10 | 6.99 |

最高分并列时最后一单停在第 7 次点击后，复核提示插入时停在第 6 次点击后。两条路径都只保留此前五张的学习记录。单次顺序运行受机器负载和缓存影响，两项改动的独立时间贡献未知。画面校验无法排除 OCR 对新增文字的误读。这个样例依赖白底、分行和独占输入，不能据此估算真实模型、游戏或第三方应用的端到端速度。

## English

Use the commands above from the repository root on macOS with Swift, Python 3.10+ and Pillow. Both options are off by default. No browser, model service or global mouse is used.

- `--incremental-menu` learns a heading and distinct full-width button strips on the first menu of each draft. It requires white separators. Returning rows can move vertically. Their RGB content, order, heading and previous receipts must match. OCR reads just the new pair of lines on the right. Both must match the last selection before the template advances. Unsupported initial layouts retain full OCR. Unexpected changes after activation stop the session. Every score table still gets full OCR.
- `--compare-image` requires a single owner of the private AppKit capture pipe. Each recheck renders a fresh bitmap. Only the same revision, compatible bitmap layout and identical raw pixel rows allow reuse of the previous PNG. Input and sealing invalidate the retained bitmap.
- Inspect `records[].menuReads` for crop bounds in screenshot pixels. The table above reports cropped reads, OCR pixels including retries, PNG bytes excluding protocol overhead, and summed seconds inside the drafts. Timing includes checks and OCR worker startup on demand. Compilation and fixture launch are excluded. Adding `--capture` includes disk writes.

One sequential offline run per configuration used six synthetic drafts with a fresh learner per batch. Both made 180 renders, 91 OCR calls and 61 scripted requests. All 84 targets and all 90 observed states agreed. The 28 shifted taps stayed inside their intended controls. Tie and interruption runs stopped after seven and six taps on the final draft. Timing can vary with cache and system load. These measurements do not isolate each optimization or measure live Harness speed. Matching pixels cannot guarantee correct recognition of new text.
