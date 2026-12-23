# 按钮换行后，代理记得的是名字还是位置？

[打开十二轮回放](../../samples/variants.html) · [运行示例](../../variant-demo.cjs) · [接入路由器](../../index.cjs) · [记忆更新](../../variant-memory.cjs)

在 GitHub 下载原始 HTML，用本地浏览器打开。左边是一轮操作中刚刚消失的结算页。右边是随后出现的可逆预览菜单。点“点击前”可以核对真实落点，高亮来自点击后的截图。粉圈与数字放大框仅用于回看。

## 三个值得对照的时刻

1. **第 7、8 轮**。先前的三次示范同时符合“选同一个名字”和“点同一个位置”。两个判断第一次分开时，脚本教师独立选了一次。本地必须看到同一个名字换过位置，并且动作和效果都被核对，才会跨位置复用。
2. **第 9、10 轮**。先看右图，点“点击前”。两轮的列表逐字节相同。左图只差 16 个像素，入场券消耗分别为 0 和 8。系统本地选了第二行 REPLAY 和第三行 TICKETS。这是各自首次被放到该行。若同一目标下只看当前列表，一个确定性选择器在这两轮必然选同一行。
3. **第 11、12 轮**。左图第一次出现额外确认框。代理只读这张提示，转到下一页后由脚本教师选择 LAPS 预览。熟悉的 8 张提示回来后，本地重新选择 TICKETS。全程只操作预览页，没有确认消耗或再次挑战。

回放来自隔离 Chromium 中的自绘 Canvas 和本机 Apple Vision。12 次输入逐一核对了按下、抬起、点击、选中名称、最终高亮和授权。9 次脚本决策，3 次本地选择。本次保存的回放对 36 个选项做了 3 次新识字，33 次复用局部识字结果。每轮仍然重查两次控件范围。缓存到期可以增加识字次数。

示例脚本教师按已知的合成图案解码数字或弹窗，只返回名称。应用掌握完整的可逆输入区域和独立答案。学习器没有收到场景编号、数字位置、名单顺序表或正确坐标。能复用的是见过的提示和已核验的名称关系。它没有学会识别任何新数字的含义，也没有测量在线教师的速度。

## 一条记忆如何成立

**使用条件**是相同目标下，两种可能的选择依据为固定名称与固定位置。选择器只会接管名称选择。若真实任务依赖金额阈值、相对顺序、上一次选择、随机状态或其他不可见信息，请先交给原代理处理。不要把“排序后选第一条”当作按名字复用的任务。例子限制在允许撤销且有独立结果检查的选项。

- 第一次成功的教师选择留下标签和此次选项的位置。以后先在本地预测，再让教师独立决定。默认至少两次影子核对通过。此前若两个解释一直相符，只能在它们仍相符时复用。
- 当两个解释首次给出不同选项时，继续由教师接管。如果教师换了位置仍选原名，固定位置已无法解释历史。若同一上下文教师选了另一名称，即使这次操作正确，这条记忆仍会被冻结，其他记忆不受影响。
- 记忆索引绑定宿主、权限、任务、目标、图片尺寸和完整上屏像素。下屏的非控件部分、所有槽位的几何、标签与整块图像也要一致。只允许同尺寸控件连同完整标签一起换位置。候选重名、重叠或两个同尺寸控件视觉上无法区分时会拒绝。多个位置不等于证明可以处理任意未来布局。
- 本地执行不增加学习证据。默认连续 7 次本地后回到教师抽查。每个路由器最多 64 个不同组合，满后陌生组合走教师，不挤掉已隔离的冲突。关闭或显式重置会清空记忆。重置不会重用旧版本。
- 前后图的差异只允许在目标框内，要求至少 8 个点有一个色道变化不小于 16。框外变化一个字节，或原来学过的选项出现不同的高亮结果，都会中止并要求检查。已经发出的动作不自动重试。应用还必须独立验证目标和实际后果。

## 接到现有代理

在 [两屏接入范例](TWO-SCREENS.md) 的宿主上，使用下列配置。已有代理的 `vision.decide` 必须能按完整名称选择或明确停手。外部模型会收到当前任务和两张图，仅限已获得这两张图的外发授权时使用。没有位置提示传给教师。

```js
const {createCuePageRouter} = require('./page.cjs');
const {pairTargetTeacher} = require('./teacher.cjs');
const {createMacRegionTargets} = require('./regions.cjs');

function connect(owner, vision) {
  const reader = createMacRegionTargets({regions: owner.regions});
  const router = createCuePageRouter({
    ...owner.pageOptions,
    variantRecall: 'label-or-slot',
    decide: pairTargetTeacher(vision),
    readTargets: reader
  });
  return {
    run: (scope, goal) => router.run({scope, goal, allowLocal: true}),
    counts: router.counts,
    async close() {
      router.close();
      await reader.close();
    }
  };
}
```

`owner.pageOptions` 提供页面、独占会话标识、授权、版本、等待换屏、可逆声明和独立验收。`owner.regions` 给出当前整组可操作框，不给出正确项。调用必须串行，关闭前要等宿主回调结束。该模式还可以配 [网页文字定位器](NAMED-TARGETS.md) 或原生 `createCueRouter`。不能和纯直通或装饰区归一化同时启用。

这份示例直接在两张已稳定的画面上做选择。它没有启用 [连续画面预读](ANTICIPATE.md)。如果宿主已有 `pauseLocal`，它仍有最高否决权。暂停时当轮由教师处理且不学习。仅当明确记录允许复用、任务前提成立且所有守卫通过，才会按当前控件表重新定位。仅凭看过录像不能授权动作。

## 离线复现

在 macOS 完整源码仓库的 `tools/cue-choice/` 中运行。需要 Node、Swift、Apple Vision、Playwright 和 Chromium。输出指定为新文件。这个脚本不会访问真实应用、账号或在线模型。

```sh
node variant-demo.cjs /tmp/rl-variant-run.json
node variant-report.cjs /tmp/rl-variant-run.json /tmp/rl-variant-view.html
node --test --test-concurrency=1 test/variant-*.test.cjs
```

原始记录含完整合成图片。回放生成器专门检查这个样例的时序、落点、效果和数据结构，不能验证外部记录的来源。

[MITNC-1.0](https://github.com/zhangjs0303/ReflexLoop/blob/main/LICENSE) · **#KeepAIResearchOpen**
