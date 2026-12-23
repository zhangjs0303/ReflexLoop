# 每次只接一单的代理，也能积累经验吗？ / Remember choices across agent restarts

[English](#english) · [跨工单复用 / Record URLs](DRAFT-RECORDS.md) · [进程内记忆](DRAFT-MEMORY.md) · [网页要求](DRAFT-TABLE.md) · [视觉代理](DRAFT-VISION.md) · [测试](../../test/draft-store.test.cjs)

有些代理处理完一张单就退出。用可选的本地记录，下一位执行同一工作流的进程可以接着判断哪些选择规则可靠。每次请求都要重新读表、核对权限和结果。

## 看八个独立进程做八次选择

在装有 Playwright 和 Chromium 的 macOS 或 Linux 上，从仓库根目录运行。演示在临时目录工作，结束后删除该目录。无需账号。

```sh
node tools/cue-choice/restart-practice.cjs --forget
node tools/cue-choice/restart-practice.cjs
```

每行的 pid 是执行该请求的 Node 子进程。每个子进程还会另开浏览器。第一条每次清掉进度，第二条保留同一批内的记录。两条命令都从零开始。

- 第 1–3 项逐渐排除固定名称和固定行号。第 4、5 项用新输入核对预测。
- 第 6、7 项显示 `resumed local`，说明新进程从当前数据算出了答案。
- 第 8 项把“最早”改成“最晚”，显示 `new agent`，说明新目标单独学习。

加 `--direct` 可以保留记录并每次都问教师。加 `--trace` 看逐次结果。macOS 可加 `--ocr` 用 Apple Vision 读取表格裁剪图。教师由示例脚本排序日期。这里只验证离线流程，没有调用在线模型。`totalMs` 包括子进程和浏览器生命周期、临时存储、任务及核验，`wallMs` 只计单次请求从读表到核验。

## 进程之间传递什么

每次教师答完且操作通过核验，记录每条候选规则在当时是否选中了同一行。可以选中记为 y，明确冲突记为 n，取最小或最大值时遇到平局或空集合记为 -。平局本身不能排除竞争规则。名称、输入和行号只留下用于比较是否重复的摘要。本地操作只推进复查计数，不会给自己增加成功示范。

重新打开时，先根据当前表格和任务重建候选集，再按原顺序重放这些判断。重放不访问应用，不调用教师。连续本地选择五次，下一次要问教师。旧授权、坐标、截图、原始行值和可直接执行的规则都不入库。相同名称或少量行号的摘要很容易猜出含义，请把整个目录当成敏感数据。

## 给自己的代理接上

只在可信、无外部业务后果且可撤销的原生草稿复选框页面启用。目录和策略由宿主提供。不要从页面文字中获取权限或存储路径。默认 `createDraftMemory()` 继续只在进程内保存。

```js
const {openDraftMemory, attachDraftTable} =
  require('./tools/cue-choice/playwright/index.cjs');

async function decideOne({page, instruction, agent, policy, directory, signal}) {
  if (await policy.allowsDraft(page, instruction) !== true)
    return {status: 'handoff'};
  const memory = openDraftMemory({
    directory, domain: policy.ownerAndVersion,
    retainEvidence: true, retentionMs: 86400000
  });
  let session, result;
  try {
    if (memory.counts().blocked) return {status: 'inspect'};
    session = await attachDraftTable({
      page, memory, scope: policy.workflow, discover: true,
      reversibleDraft: true,
      decide: (task, opts) => agent.chooseLabel(task, opts),
      approve: (task, goal, opts) => policy.allowsChoice(task, goal, opts)
    });
    result = await session.run({instruction, on: true, reuseChoice: true, signal});
    return result;
  } finally {
    try { await session?.close(); }
    finally {
      if (result || memory.counts().blocked) memory.saveAndClose();
      else memory.discardAndClose();
    }
  }
}
```

`directory` 是现有可信本地父目录的绝对路径。每个账号和策略单独使用一个目录。宿主提供的 `domain` 绑定账号、教师和策略版本，`scope` 标明工作流。默认按完整 URL 区分记忆。表格标识、可见表题、输入方式、列结构、指令和目标开关方向也会参与检查。相同界面下的业务变化仍需宿主主动区分。需要固定列含义时传入[已核准的列映射](DRAFT-DISCOVERY.md)。

### 保存与异常处理

- `openDraftMemory` 使用现有的本地 [vault](../../../../vision/vault.cjs)，在父目录下独占 `.reflexloop-draft`。密钥和密文同在这个私有目录。它无法抵御同一账号下的恶意进程或整个目录被回滚。不要同步、共享或提交目录。
- 每份记忆最多容纳八个任务，每个任务最多保留 256 条事件。达到上限后该任务下一次从头学。默认有效期为首次创建起一天，可选一秒至三十天。反复保存不会续期。到期后新打开的记忆从零开始，未核查的异常仍会阻止操作。
- 关闭页面适配器后，调用一次 `saveAndClose()` 保存，或 `discardAndClose()` 放弃全部记录。后者同样保留待核查状态。两次保存之间只允许一个持有者。一个仍在运行的持有者会使其他进程收到 `vault-busy`。
- `inspect` 表示可能已有操作生效。关闭适配器，独立检查实际结果。确认可以重新开始后，再对打开的记忆调用 `clear()` 并 `saveAndClose()`。如果保存失败，先检查页面，禁止自动重试点击。意外退出可能留下锁文件。确认原进程已经停止并核查上次操作后，改用新的空目录，保留旧目录供检查。
- 若要删除已关闭的记录和密钥，向 `eraseStoredDraftMemory` 传入与打开时一致的配置。过期只限制复用，程序不会在后台定时删除文件。

## English

Each command launches eight independent Node workers and eight headless browsers. The first clears evidence before each step. The second retains it across workers within the batch. Each batch uses a fresh temporary directory and removes it on exit. A new process should choose locally on steps six and seven and call the teacher for the reversed goal on step eight. Add `--direct` to always ask, `--trace` for JSON or `--ocr` on macOS for Apple Vision with a scripted teacher. No live model is involved. Batch time includes startup, storage and teardown.

The opt-in journal retains candidate agreement, abstention, fingerprints, local audit events and revocations. A fresh process derives candidate rules from the current schema and replays the evidence without invoking the teacher or the application. Five local selections require a teacher audit on the next choice. It stores no grants, coordinates, raw row values, executable rules or screenshots. Fingerprints can reveal low-entropy values.

Use the example only on trusted reversible drafts with no external effects. The host supplies a private absolute parent directory, owner and policy version, workflow scope, authorizer and read-only agent. Keep a separate directory for each owner and policy. Use a fresh scope when semantics change. Inspect the current page and authorize it on every visit. The default in-process API never writes a journal.

The private directory holds both the key and sealed record. Protect it from other processes and rollback. Only one owner may be open. Close the page adapter before saving or discarding exactly once. The limit is eight contexts and 256 events per context. At the limit the next request starts cold. Retention defaults to one day from creation and never extends on save. Expiry prevents reuse. Files remain until opened again or explicitly erased with the original options.

On an uncertain effect, review the application before clearing the blocked owner. Never repeat a possible click on a save error. An abrupt exit may leave a lock. Verify the old process is gone and check the actual outcome before starting cold in a new directory. Keep the old directory for diagnosis.

MITNC-1.0
