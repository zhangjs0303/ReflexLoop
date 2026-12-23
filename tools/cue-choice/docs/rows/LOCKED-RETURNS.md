# 回到已核验的面板 / Returning to a verified panel

[English](#english) · [Python 独占面板 / PanelOwner](PANEL-OWNER.md) · [首次接入](../switches/MUSCLE.md) · [面板提前出现](VISIT.md)

打开 B 页的 Mail，切到 C 操作，再回 B 打开 Chat。第二次回 B 时，能否保留上次的画面核验，又按这次的新目标操作？

只有在宿主能锁住已渲染完成的面板、排除其他变化时，才可以用两次现场观察替代重新等待 300 毫秒。此功能默认关闭。**锁由宿主实现。** 如果只有截图、普通标签页或仍可能出现异步更新，保留默认设置。

## 本机复现

在已安装 Playwright 与 Chromium 的仓库根目录执行。两次都是隔离的十一项操作，教师直接读 HTML 勾选状态。第 8 步出现弹窗，应停止输入。第 9 步恢复时需要完整观察。只有第 10、11 步回到 B 和 A，第二条命令才应显示 `locked-return`。

```sh
node tools/cue-choice/practice.cjs
node tools/cue-choice/practice.cjs --locked-returns
```

在 macOS 上可同时给两条命令加 `--pixels`，让 Apple Vision 从截图找标签。末尾加 `--trace` 可输出 JSON。不要把真实用户的标签、截图或授权令牌放进公开日志。

- `elapsedMs` 从调用控制器到返回。包含点击、效果检查和等待。
- `requestMs` 对应终端的 `incl-nav`。还计入示例换页、渲染和读取初态。浏览器启动、保存证据和结果评分不在其中。不要把两个时间相加。
- `result.watch.samples` 只统计判断页面身份的帧。输入与验收还会另外截图。两组熟练后的教师读图次数都应为零。

## 接入条件

在 JS 的 `createSwitchPilot`、`createHarnessSwitchPilot` 或 `attachSwitchPanel` 构造参数里传入可选的同步函数 `returnLease`。调用 `run` 的代理无权提供这个函数。宿主仍要维护 `watchVisit` 或 Playwright 的 `scope().visit`，并独立检查账号、任务、布局、权限和真实输入。

1. 宿主在切页后等待渲染完成，取得独占权。冻结其他输入、导航、动画、定时器、异步响应以及任何可能改变内容或点击含义的事件。仅允许本次请求的正常操作和相应的可撤销效果。独占必须保持到整个操作及验收结束。
2. 不能保证时返回 `undefined`，按原方式检查。可以保证时，返回仅含 `visit` 和 `signal` 的普通对象。访问号与当前访问一致。每次新访问使用新的原生 AbortSignal，在请求期间反复读取时返回同一个信号。失去独占权前同步撤销。只创建一个 AbortController 无法锁住页面。
3. 信号一经读取即消耗，陌生页面也可能消耗它。若已撤销、被替换或复用，停止请求。已尝试输入、收到 `inspect` 或有未结束的 I/O 时先独立检查，不可自动重发。

```js
// The host already holds the exclusive reservation before calling run.
// Read its current state synchronously. No task or label enters this hook.
function returnLease() {
  const hold = owner.currentReservation
  if (!hold?.exclusive || !hold.renderComplete) return undefined
  return {visit: hold.visit, signal: hold.signal}
}
```

[本地示例](../../settings-fixture.cjs)使用没有网络、动画和后台任务的隔离设置页。[练习入口](../../practice.cjs)串行处理命令。宿主在改变面板或弹窗之前撤销信号。

## 哪些验证仍然发生

控制器只在本地技能已启用、从另一页切回、该页最新验收终态与当前完整图像及原始 PNG 摘要都一致时使用这条路径。之前见过的旧状态不能充当最新终态。第二次现场截图还要与第一次字节和版本一致，间隔不得超过 250 毫秒。此前的鼠标坐标和目标都不构成操作授权。

新页面、恢复、提前准备、单独的迁移测量模式保留原先的检查。受保护的返回仍检查当前目标、完整控件清单、两次授权、派发期限、实际输入前的画面和操作结果。两帧无法预测稍后才会出现的提示。无法保证冻结时，不要启用本选项。

## English

The second command opts into faster returns on an isolated, reversible surface. Both commands run the same native checkbox test teacher. Append `--pixels` to both on macOS for local screenshot OCR and `--trace` for JSON. Compare steps 10 and 11 using `requestMs` including navigation, rendering and initial state reads. Browser startup, evidence saving and scoring are excluded. Step 8 must stop on the overlay. Step 9 still requires full recovery.

An owner may pass the synchronous `returnLease` hook above at construction. Only use this when the host can hold an exclusive reservation on a fully rendered, quiescent panel through verification. Block unrelated input, navigation, animations, timers and external changes. A signal alone cannot do this. Return undefined when unavailable. Otherwise supply a fresh native AbortSignal tied to the current visit. Keep it identical throughout the operation and abort it before any loss of exclusivity. Never replay a signal. Inspect pending I/O or uncertain input independently.

Only a local skill returning from a different panel can use the most recently verified full postcondition for that panel. Two fresh captures must match in bytes and version within 250 ms. New layouts still use the ordinary stability window. A protected return retains the independent permission, dispatch and effect checks. It cannot detect a future popup. Leave this disabled for uncontrolled applications.

License · MITNC-1.0
