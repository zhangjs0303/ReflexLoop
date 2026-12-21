# ReflexLoop Vision 1.4.0

## 在标准单选界面核对实际选择

`createWebSelection` 从独占 Chromium 页面读取当前可见选项、元素身份和原生或 ARIA 选中状态。`createSelectionRouter` 在同一输入授权内比较前后快照。两者都不需要给目标网页加脚本。完整接入示例在精简包 README 和完整包 VISION.md。

1. 原代理只看截图和目标。复用时，记忆仍须根据当前图独立预测落点。读取器只在已经提出候选后参与检查。
2. 初始全空、唯一可执行候选和指定的任务条件必须成立。点击后要求控件身份与排列稳定，唯一选中项等于候选，变化只在目标行内。结构变化或检查失败时不重试。
3. 明确声明可见参考字段时，可在本地检查精确文字相等。非此类目标需要业务验收或显式的模型复核。控件读回本身不能证明任务正确。
4. 已学成的列表在本地执行时，只有经过复核的行内原生单选圆点允许少量边缘变化。仍检查整行范围、字形、填充、差异数量、边缘和幅度。不会学习或保存这次新绘制的变体。原有坐标和文字路由默认行为不变。

## macOS

将 SelectionAccessibility.swift 与 TargetAccessibility.swift 一同编译。已有授权的应用提供应用、窗口与完整控件组句柄。用相同的授权代次及连续版本号各读取一次，调用 `SelectionAccessibility.confirm(before:after:target:)`。它检查 AXRow 或 AXRadioButton 的状态转移。接入方仍须保证独占、授权、同一画面和独立的任务判断。组件自身不申请系统权限，也不生成输入。

## 验证范围

在 vision 目录执行 `node --test test/selection-*.test.cjs`。浏览器用例需要本机 Playwright 和 Chromium，Swift 用例需要 macOS 与编译器。缺少相应依赖时查看跳过项。单元测试使用人工构造的输入与回执，仅核对接入行为，不代表在线模型速度或真实应用通过率。

MITNC-1.0 · #KeepAIResearchOpen
