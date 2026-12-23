# 每次重开浏览器，还能越做越熟吗？ / Learning across browser restarts

[English](#english) · [跨工单复用 / Record URLs](DRAFT-RECORDS.md) · [跨进程保存 / Persist across workers](DRAFT-RESTART.md) · [表格识别](DRAFT-DISCOVERY.md) · [接入视觉代理](DRAFT-VISION.md) · [测试](../../test/draft-memory.test.cjs)

一张草稿表只操作一次就关掉。如果学到的内容跟着网页一起消失，下一张表又得从头开始。让运行中的 Node 进程保管选择记忆，浏览器就能随用随开。每次都要重新读页面，代理不能沿用上一次的点击位置或授权。

## 直接体验

在安装了 Playwright 和 Chromium 的仓库根目录执行。每条命令都会处理同样的八个离线例子，每次请求前都启动新的无头 Chromium。

```sh
node tools/cue-choice/draft-practice.cjs --discover --reopen --forget
node tools/cue-choice/draft-practice.cjs --discover --reopen
```

第一条每次清空记忆。第二条让八次请求共用一份记忆。观察两栏输出。

| 输出 | 你可以据此判断什么 |
| --- | --- |
| `new agent` | 第一次遇到这项任务，问教师 |
| `resumed agent` | 找到之前的进度，这次仍然问教师 |
| `resumed local` | 从这次的新数据算出目标，不问教师，仍须通过权限和结果检查 |

前三次逐步排除固定名字、固定行号。再用两次不同输入检查剩下的规则。第六、七次可以本地选择。第八次改为选最晚日期，系统开始另一份记忆。换回原指令仍能继续之前的进度。

在 macOS 上加 `--ocr` 让本机 Apple Vision 读图，示例脚本负责日期排序。加 `--direct` 可以保留学习、强制每次问教师。加 `--trace` 输出逐项 JSON。脚本不调用在线模型。每步的 `wallMs` 从开始读表计到页面核验结束，不含浏览器启动、换表、外部评分或关闭时间。整批的 `totalMs` 包含这些操作。

## 接入方式

把记忆对象放在页面生命周期之外。每个可信账号及权限环境各自创建。下面的函数由你的应用传入已授权的页面、任务、只读教师和审核策略。

```js
const {createDraftMemory, attachDraftTable} =
  require('./tools/cue-choice/playwright/index.cjs');

function forOneOwner(scope, agent, policy) {
  const memory = createDraftMemory();
  return async function visit(page, instruction, signal) {
    if (await policy.allowsDraft(page, instruction) !== true)
      return {status: 'handoff'};
    const draft = await attachDraftTable({
      page, discover: true, reversibleDraft: true, memory, scope,
      decide: (task, opts) => agent.chooseLabel(task, opts),
      approve: (task, goal, opts) => policy.allowsChoice(task, goal, opts)
    });
    try {
      return await draft.run({instruction, on: true, reuseChoice: true, signal});
    } finally {
      await draft.close();
    }
  };
}
```

只在可信、可撤销、无外部后果的草稿表使用。应用调用一次 `forOneOwner`，在之后的页面里复用同一个 `visit`。每次必须等上一次结束。如果表题与指令不同，另传可信的固定 `caption`。更换教师、账号、权限策略或任务语义时创建新记忆。不要把页面文字当作权限范围。

- `scope` 由宿主提供，用来区分工作流和策略版本。默认按完整网址逐字匹配，包括查询参数和片段。识别模式、表题、表格 ID、教师输入方式、列映射、指令和目标开关状态也参与检查。相同表头对应不同业务含义时，宿主必须主动区分。
- 同一表面的有效列含义发生改变会触发 `draft-mapping-changed`。这项检查仅覆盖尚在记忆里的表格。长期固定列约束时，额外传入 `expectedMapping`。
- 同一记忆同时只能绑定一个适配器。最多记住八个上下文，超出时移除最久未用的一项。保留候选规则、字段名、名称和输入的摘要及复查计数。摘要可能泄漏低熵数据，按敏感信息对待。不保留截图、行名称原文、坐标、页面句柄或之前的授权。进程退出就清空。
- 连续本地选择五次后，下一次必须再问教师。否决会冻结当前规则。返回 `handoff` 时交还控制。返回 `inspect` 时可能已有操作生效，整份记忆清空并锁住。先核对实际效果，关闭适配器后才可用 `memory.clear()` 从头开始。不要自动重试。可用 `memory.counts()` 查看容量和锁定状态。

## English

Run the two commands above with Playwright and Chromium. Both launch a fresh offline browser for each request. The first clears memory every time. The second keeps evidence in one Node process. A resumed entry can still need the teacher. Only the source `local` means the current rows were evaluated without asking it. New goals learn separately. The demonstration uses a scripted teacher. On macOS, add `--ocr` for Apple Vision and a date sorter. Per-step timing excludes browser startup, population, external scoring and shutdown. The batch value `totalMs` includes them.

Use the example only on trusted reversible draft tables. Create one owner function per account and policy, then reuse it across sequential visits. Pass a trusted scope and authorize each page before attaching. Always await close. Each visit reads the new controls, checks the decision and verifies the resulting state. DOM activation cannot establish business correctness.

By default the exact URL, scope, table identity, caption, input mode, column roles and types, instruction and desired state separate the tasks. Changed columns on a remembered surface stop the request. Use a pinned mapping for durable schema restrictions. Start over on policy, teacher, account or semantic changes. The adapter cannot detect an invisible business change.

One memory supports eight contexts with least-recently-used eviction. It retains candidates, field names, fingerprints and audit counters in process only. Keep this data private. No screenshots, raw row names, page handles or grants are saved. Local use does not teach itself. The sixth choice after five local uses requires the teacher even across browser restarts. A veto freezes that context. On handoff return control. On inspect, independently review the possible effect. Memory is cleared and blocked until the adapter closes and the owner explicitly clears it. Never replay an uncertain action.

MITNC-1.0
