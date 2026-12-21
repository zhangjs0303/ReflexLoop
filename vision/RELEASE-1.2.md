# ReflexLoop Vision 1.2.0

**界面只允许很短时间内选择，复核却要等得更久，怎么办？**

现在可分别指定发起输入的时限和完成核验的总时限。前者约束每一步最后一次放行，后者覆盖完整的单步或队列。两条路径都执行同一检查，熟练后本地选点也不能超时补点。

~~~js
const {createVisionRouter} = require('reflexloop-vision')
const router = createVisionRouter({host, vision, review:'agent', measure:true})
const turn = await router.run({
  scope, goal, allowLocal:true, dispatchWithinMs:250, timeoutMs:60000
})
~~~

这里的时间只用来说明接口。假设应用规定发起期限为 250 毫秒，决定和最后一次授权恰好花了 250 毫秒，这次就停手。若在第 240 毫秒获准发出输入，复核超过 250 毫秒仍可继续，直到总时限耗尽。总时限更早或恰好同时到达时，按总超时处理。

## 怎样升级

- 仅 `createVisionRouter` 的 `run` 和 `follow` 接受 `dispatchWithinMs`，整数范围 1–1800000 毫秒。省略时调用约定和结果结构不变。队列逐步计时，从 `next` 返回并通过通知检查后算起。等待下一项和上一步复核都计入队列总耗时。
- `createPixelPage` 已接入。自有宿主需声明 `guardedInput:true`，在独占、可撤销的界面上完成实时核对，随后在 `act` 内同步调用一次 `commit()`。只在返回 `true` 时紧接着发出输入。不能在两者之间等待。未开启时限时无此回调。完整示例见精简版 README 或完整包 VISION.md。
- 超过输入期限且未放行会返回 `handoff` 和 `dispatch-expired`。放行后总超时可能返回 `inspect`。请先停手，保持独占直至所有在途操作结束，核实界面后再调用 `router.forget()`。它会清空所有目标的学习记录。用新任务版本和新授权恢复，不能直接重试原动作。

## 怎样核对

在含测试文件的目录执行 `node --test test/vision-dispatch*.test.cjs`，离线复核截止时刻、延迟复核、取消和权限变化。输入时限记录在每步的 `dispatch` 中，独立于可选计时。对比 `timing.dispatchMs` 和 `dispatch.committedMs` 能看出从进入操作阶段到放行用了多久。后者为空说明没有得到许可。许可无法证明浏览器或操作系统已经处理了输入，仍要看最终回执。

要比较熟练操作和原代理，先保证同样的任务、权限、输入时限和复核要求。对照组在独立重置的宿主上使用 `review:'agent', direct:true`，每步 `allowLocal:false`。同时看成功完成数、错误、超时和整批用时，保留所有回退与等待。只有实际测量才能判断速度差异。

MITNC-1.0 · **#KeepAIResearchOpen**
