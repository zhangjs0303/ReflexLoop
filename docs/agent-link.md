# 让现有 Agent 的点击变成练习样本

[English](#node-agent-integration) · [Playwright 离线示例](../examples/observe-playwright.cjs) · [Node.js 接口](../examples/motor.cjs)

在你能修改的 Agent 里，给它原有的单击函数加一层观察。Agent 照常决定点哪里。观察器先看一张窗口截图，独立猜一次，把预测留到点击后再对照。它不需要按钮框、DOM、游戏规则或预先录制的动作，也没有鼠标控制权。第三方 Agent 的点击只有经过这层函数才会被看到。

## 先在离线画布上走一遍

在 macOS 或 Linux 的仓库根目录执行。需要 Python 3.10+、Node.js 20+ 和本地 Chromium。安装依赖需要下载，运行示例时只使用新建的离线无头页面。

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install '.[motor]'
npm install --no-save --package-lock=false --ignore-scripts playwright@1.60.0
npx playwright install chromium
REFLEXLOOP_PYTHON="$(command -v python)" node examples/observe-playwright.cjs
```

运行时可选加 `--passive` 省略独立验收，第五张仍然只给出影子预测。加 `--report preview.html` 可保存合成界面的离线逐帧记录，路径需尚不存在。

默认模式下，脚本教师在四次独立任务中点同一个移动图标。前四次预测依次为 `abstain → shadow → shadow → suggestion`。第五次图标又换了位置，程序只预测、没有点击。示例核对位置、四条观测记录和 `inputControl: false`，退出时删除临时记忆。这个例子只检验接口、坐标和先预测后核对的顺序，不能说明真实游戏的表现或提速。

## 接上自己的点击函数

先按 [QUICKSTART](../QUICKSTART.md) 安装本地 Node 包，Python 端另装同版本的 `motor` 依赖。以下例子使用 Playwright 的普通视口截图。换桌面 Agent 时，`capture` 返回同样四个字段，`click` 继续使用宿主本来的执行函数。

```js
const { createMotorObserver } = require('reflexloop-cu/motor');
const { join } = require('node:path');
const { homedir } = require('node:os');

async function run(page, agent, task) {
  const memory = createMotorObserver({
    app: 'my-workspace',
    goal: 'enable-preview',
    store: join(homedir(), '.reflexloop', 'motor'),
    python: process.env.REFLEXLOOP_PYTHON || 'python3'
  });
  try {
    await memory.status(); // optional startup check
    const click = memory.wrapClick({
      episode: task.runId,
      capture: async () => ({
        png: await page.screenshot(),
        windowId: page,
        ...page.viewportSize()
      }),
      click: page.mouse.click.bind(page.mouse),
      onObservation: ({ recorded, reason, prediction, result }) => {
        console.log(prediction?.kind, recorded, result?.learned, result?.reason ?? reason);
      }
    });
    // The host supplies run(), decides each point and awaits each click.
    return await agent.run(task, { click });
  } finally {
    await memory.close();
  }
}
```

这个示例假设 Agent 独占一个固定视口的页面，`agent.run` 和 `task.runId` 由调用方提供。真实宿主需要在发出输入前重新核对窗口、画面和操作权限。预测会增加等待时间。宿主失去权限时，应直接拒绝执行。观察失败只会停止记录，原点击函数仍会被调用一次。

| 接口 | 约定 |
| --- | --- |
| `app`、`goal` | 记忆分区。同一目标跨轮保持一致，账号、权限或任务变更时换分区。使用无敏感内容的短标识，命令行参数可能被本机其他进程看到。 |
| `episode` | 独立一轮用一个标识，同一轮中的多次点击共用。可以传同步函数返回当前标识。与 `app`、`goal` 一样，使用 1–160 个可打印字符，首尾不留空格。 |
| `capture()` | 返回 `{png, width, height, windowId}`。截取单个授权窗口的完整可用画面。PNG 采用 8 位图，单张最多 12 MiB。`width`、`height` 使用点击坐标系，`windowId` 使用同一个页面对象或稳定 ID。 |
| `click(x, y, options?)` | 左上为原点，逐次等待单击。观察器按截图像素宽高与窗口尺寸的比例换算，原参数保持不变。双击、右击、跨窗口或尺寸变化会放弃这次学习。切换页面对象时关闭并重建观察器。 |
| `verify({before, after, x, y, value, episode})` | 可选。收到两张 PNG、原始点击坐标、原函数返回值和轮次。独立证实目标达到才返回 `true`，明确失败返回 `false`，不确定返回 `undefined`。仅画面变化或点击调用返回不能证明任务成功。 |
| `onObservation(event)` | 在原点击之后调用。`recorded` 说明观察请求收到正常答复，`result.learned` 才表示学到样本。`prediction` 是点击之前的预测，坐标使用 PNG 像素。 |
| `timeoutMs` | 默认每次观察回调或 Python 请求最多等 15 秒。宿主点击不受这个超时控制。超时不会自动取消回调中的外部操作，请让观察回调只读。 |

不提供验收时，样本默认标为 `unknown`，可以形成影子预测。升为 `suggestion` 至少需要三个独立成功轮次、两次点击前预测命中以及图案中心的实际位移。即使是建议也不会驱动输入。原点击抛错会原样抛出，返回 `false` 或 `{ok:false}` 会跳过学习，已发出的操作不会重试。想核对连接可调用 `await memory.status()`。收到 `motor-closed` 时关闭旧对象，检查 Python 安装和目录权限后再建连接。

## 隐私与清除

截图经本机标准输入传给 Python。此适配器不上传或保存整张截图。记忆文件仍含可还原的局部图块、粗略画面特征和历史统计。不要在涉及密码、支付或无关隐私的界面开启观察，也不要把记忆文件放进仓库。目录归当前用户独占，权限 `0700`。同一目录、应用和目标同时只允许一个写入者。

关闭该观察器后，可查看或删除上例分区。删除命令只清除对应的应用和目标。

```sh
python -m reflexloop motor status --app my-workspace --goal enable-preview --store "$HOME/.reflexloop/motor"
python -m reflexloop motor forget --app my-workspace --goal enable-preview --store "$HOME/.reflexloop/motor" --confirm
```

## Node Agent integration

Use the setup commands and CommonJS example above with matching Node and Python 2.0 packages on macOS or Linux. The optional Playwright example uses a scripted teacher and a fresh offline canvas. It makes four clicks at different locations, then predicts a fifth location without input. It measures integration correctness only.

Wrap an existing agent's single left click. Only calls through this wrapper are observed. The agent owns all input and must revalidate the current page, permissions and intent at dispatch time. Observation adds latency. Await each call before starting the next. The wrapper asks the local Python worker for a prediction before delivering the original arguments to the host. It exposes the prediction to the listener only after the action. It never retries a click or accepts a suggestion on the agent's behalf.

- Return `{ png: Buffer, width, height, windowId }` from `capture()`. Scope the PNG to one authorized window or viewport. Use a stable object or ID, viewport dimensions in click units and window-local coordinates. A 2× screenshot maps a click at (20, 30) to PNG pixel (40, 60). Keep the same geometry throughout a click.
- Use stable, nonsecret `app` and `goal` labels. Give each independent run one `episode` ID. Optional `verify` returns true for independently confirmed success, false for a known failure, or undefined for unknown. A pixel change alone cannot verify success. Unknown examples can support shadow predictions but cannot promote a pattern on their own.
- The original click's result or exception passes through. A thrown error, false or `{ok:false}` skips learning. Observation failures do not cancel the host's call. Check `event.result?.learned` separately from `event.recorded`. The latter confirms only that the worker processed the observation.
- For direct integrations, await `memory.predict(before)` before the real action. After it succeeds, call `memory.observe({before, after, x, y, outcome, episode})` with the exact same pre-action PNG, an after PNG, integer pixel coordinates and `unknown`, `verified` or `rejected`. Keep each PNG under or equal to 12 MiB. Use one integration pathway at a time. Always close the worker in a finally block.
- A private local directory (mode 0700) holds recoverable patches, coarse context and statistics. The adapter uses local pipes and retains no full screenshots. Avoid sensitive surfaces. Only one process may write a given app/goal pair at a time. After closing, use the status or forget command above with your own scope.
