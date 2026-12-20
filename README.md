# ReflexLoop

**[MIT + NO CLAUDE License (MITNC-1.0)](LICENSE)**  ·  **#KeepAIResearchOpen**

[![AI 能越做越快吗？让它成为 Computer Use 熟练工](media/cover.jpg)](media/ReflexLoop-Club.mp4)

[60 秒影片](media/ReflexLoop-Club.mp4) · [Tiles 04 连续操作原速录屏](media/ReflexLoop-Tiles-v4.mp4) · [Shift · 128 BPM](media/ReflexLoop-Shift-128.m4a)

**Teach an action once. Look at the next screen before reusing it.** ReflexLoop keeps a small local memory for repeated Computer Use tasks. Try the two demos below with synthetic data, without a model account.

| 试用 | 学什么 | 什么情况下停下 |
| --- | --- | --- |
| [Tiles 0.4.0](tiles/README.md) | 从一次消除中保留图案的相对位置 | 本地连续复用时没有匹配，或者无法确认操作结果 |
| [Sheet 0.3.0](sheet/README.md) | 从一次补格中学到分组、目标列和方向 | 同组内容冲突或遇到需要核对的例外 |

## Tiles · 换个位置，还会点吗？

需要 Node.js 20 或更新版本。独立练习台只在自己的合成棋盘上操作。

```sh
cd tiles
npm ci
npx playwright install chromium
npm run tiles:play
```

在 A 盘点两格示范一次有效交换。打开「下落时先移鼠标」，点「连续复用」。换到 B 或 C 时，已有招式和位置记忆冻结。想看一次完整的固定示范，可在 `tiles` 目录运行以下命令。请给每次导出选择一个尚不存在的目录。

```sh
node tests/tiles-aim.cjs --save-fixture ./my-aim-demo
```

打开生成的 `practice.html`，按左右键切换手数，按 2 看预停位置和下一手实际首格。示范用键盘重放 [已有示例](tiles/examples/teach/assist-demo/replay.html) 的第一手 D6 → E6，随后本地完成十次交换。示范不调用模型。前十手的选格及操作前、首次消除、落稳三张图都会与已有记录逐项核对。

[识别图案](tiles/src/tile-memory.cjs) · [位置记忆](tiles/src/aim-memory.cjs) · [鼠标执行与截图核验](tiles/examples/teach/tiles-surface.cjs)

## Sheet · 教一次，换张表继续

克隆仓库后，在浏览器打开 [sheet/sheet.html](sheet/sheet.html)。先点「杭州」，再点正下方的空格。确认示范后选「下次导入自动补一次」，用内置样例换表。城市列会换位置，有冲突的订单会留给你检查。点「撤销上次」即可退回。

[操作说明和限制](sheet/README.md) · [本地例外判断](sheet/src/row-exceptions.js)

## What the film shows

- **00–15 s** · Earlier simulated form comparison. Ten submissions per arm, with different synthetic entries and one retry in the per-request arm. This clip did not benchmark Sheet 0.3.
- **15–30 s** · Earlier three-board comparison against per-move DeepSeek Harness image decisions. Each arm completed 30 exchanges. Total elapsed time including the first practice board was 343.74 s versus 59.75 s. The comparison used one paired run per layout, without advance pointer movement.
- **30–51 s** · Tiles 0.4 offline demonstration. During nine transitions the pointer ended nearer to the next target four times, farther twice and stayed put three times. This measures remaining straight-line distance. It provides no timing estimate for the new option.
- **51–60 s** · Mechanism, license and **#KeepAIResearchOpen**.

## Offline checks

After installing each package's own dependencies and Playwright Chromium, run `npm test` in that package. Run `npm run tiles:check-demo` inside `tiles` to verify the bundled synthetic example. Optional live Harness actions require a configured account and may incur charges.

The components here are controlled demos. The history of the working directory, personal sessions, credentials and raw desktop captures are excluded.


## License

ReflexLoop is distributed under the [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE). The [upstream license](https://github.com/the-shop/mitnc/blob/c60939f0d38bcd3368c16680de33d2cf96adb87a/LICENSE) excludes Anthropic, PBC and the other parties defined in its terms. Third-party dependencies retain their respective licenses.

**#KeepAIResearchOpen**
