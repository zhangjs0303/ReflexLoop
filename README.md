# ReflexLoop

**AI 能越做越快吗？让它成为 Computer Use 熟练工。**

ReflexLoop lets an agent practice a repeated interaction, keep a small local memory of what worked, and check the next screen before acting. This repository contains isolated applications for trying that idea.

## Sheet · 教一次，换张表继续

在浏览器中打开 [sheet/sheet.html](sheet/sheet.html)。先点「杭州」，再点正下方的空格。确认示范，选「下次导入自动补一次」，用内置样例换表。城市列会换位置，有冲突的订单会留给你检查。点「撤销上次」即可退回。

[操作说明和限制](sheet/README.md) · [本地例外判断](sheet/src/row-exceptions.js)

## Local checks

For the test suite use Node.js 20+ and Chromium. The default tests use synthetic inputs. The optional live Harness commands in the individual guides require a configured account and can incur charges.

```sh
cd sheet
npm ci
npx playwright install chromium
npm test
```

## Status

Private development snapshot. The demos run on their own controlled surfaces. No live desktop control or account access is required to try the offline examples.
