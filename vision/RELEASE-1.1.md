# ReflexLoop Vision 1.1.0

**只有能看图的代理，没有专门为任务写的判题器，还能复用操作吗？**

可以先让原代理保留复核。陌生任务由它决定点哪里。熟练以后，ReflexLoop 根据新截图选位置，宿主执行，当次的原代理复核照常进行。这样不需要先为每一种任务手写选择是否正确的规则。授权、输入互斥和任务来源仍由宿主管理。

~~~js
const {createVisionRouter} = require('reflexloop-vision')
const driver = createVisionRouter({host, vision, review:'agent', measure:true})
~~~

复用同一个 driver。每次应用确认当前画面可操作后，将可信的 scope、goal 和本次 allowLocal 交给 driver.run。保留对照时，在独立重置的界面用相同配置加 direct:true，并让 allowLocal 始终为 false。

## 看调用记录

在仓库 vision 目录运行 `node demo-reviewed.cjs`。脚本使用 6 张合成图和两个不同目标，每次重置画面。直通组 12 次决策、12 次复核。复用组 9 次决策、12 次复核。两边都从空经验开始。这是 SDK 的离线调用检查。它不估计实际等待时间。

在 1.0 的 `demo-router.cjs` 里，前五张图明确禁止本地选择。这里从第一张开始就允许尝试本地选择，所以其中一个目标在第五张就通过了接管条件。

## 行为与边界

- 两条路径的复核都只拿到目标和点击后的图。调用方应隔离复核会话。复核拒绝、结果不明确或超时都不得盲点第二次。应用仍可在复核后加 checkOutcome。
- minAgentMs 只按可省去的决策耗时判断。保留模型复核时，复核越慢，决策复用能节约的总时间比例往往越小。查看 decisions、reviews 和总耗时，不能只看 localCompleted。
- 当正确性取决于截图外的业务状态时，必须有应用侧核验。选择的界面要可撤销且独占。此接口不允许自动发送、支付或删除。
- 旧版多目标本地核验选项保持原义。安装不会自动开启模型复核，也不会启动任何模型。

MITNC-1.0 · **#KeepAIResearchOpen**
