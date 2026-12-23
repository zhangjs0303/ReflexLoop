// Offline smoke test. Only a new headless, offline page receives scripted
// teacher input. The observer sees PNGs and executed clicks, never the DOM.
'use strict';
const assert = require('node:assert/strict');
const { parseArgs } = require('node:util');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { chromium } = require('playwright');
const { createMotorObserver } = require('../node/motor.cjs');

function reportHtml(rows, passive) {
  const label = { abstain: '暂无预测', shadow: '影子预测', suggestion: '已有建议' };
  const coords = point => point?.x == null ? '—' : `(${point.x}, ${point.y})`;
  function marker(point, type) {
    if (point?.x == null) return '';
    return `<span class="${type}" style="left:${100*point.x/960}%;top:${100*point.y/560}%"></span>`;
  }
  const last = rows.at(-1), previous = rows.at(-2).actual;
  const moved = Math.hypot(last.target.x - previous.x, last.target.y - previous.y);
  return `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>ReflexLoop · ${passive ? '纯旁观' : '独立验收'}</title>
<style>
body{background:white;color:#111;font:16px/1.6 system-ui,sans-serif;max-width:1000px;margin:auto;padding:3vw}
h1{font-size:clamp(22px,4vw,34px);line-height:1.3}h2{font-size:19px;margin:0}
main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));gap:20px}
figure{margin:0;break-inside:avoid}.screen{position:relative;margin:8px 0}img{display:block;width:100%}
span{position:absolute;transform:translate(-50%,-50%);box-sizing:border-box}
.guess{width:23px;height:23px;border:3px solid #0873bf}.actual{width:9px;height:9px;background:#ffca17;outline:1px solid #111}
.old{width:17px;height:17px;border:2px dashed #444}
figcaption{font-size:14px;font-variant-numeric:tabular-nums}aside{align-self:center}
</style>
<h1>图标移位后，旁观者能提前找到它吗？</h1>
<p>ReflexLoop · ${passive ? '纯旁观，未提供验收。预测只供对照。' : '独立验收，由测试页面检查预览是否打开。'}
前四次由脚本教师点击。第五次只看图，教师与观察器都没点。全程使用离线合成画布，无模型调用。</p>
<p>蓝色空框表示事前预测，黄色实心方块表示随后点击，虚线框标出上一次点击。坐标单位为截图像素。</p>
<main>${rows.map(({png, prediction, actual}, i) => `
<figure><h2>${i+1} · ${label[prediction.kind]}</h2>
<div class="screen"><img alt="第 ${i+1} 次操作前的画布" src="data:image/png;base64,${png.toString('base64')}">
${marker(prediction, 'guess')}${marker(actual, 'actual')}${!actual ? marker(previous,'old') : ''}</div>
<figcaption>预测 ${coords(prediction)}　实际 ${actual ? coords(actual) : '未点击'}</figcaption></figure>`).join('')}
<aside><h2>第五张图的目标移了 ${moved.toFixed(1)} 像素</h2>
<p>上一次点在 ${coords(previous)}，这次图标中心在 ${coords(last.target)}。预测与新中心相距 ${Math.hypot(last.target.x-last.prediction.x,last.target.y-last.prediction.y).toFixed(1)} 像素。</p>
<p>脚本事先知道图标位置，观察器只用当前截图和此前经验做预测。这个示例没有测量真实游戏表现或速度。</p></aside></main></html>`;
}

async function main() {
  const { values: { passive, report } } = parseArgs({
    options: { passive: { type: 'boolean', default: false }, report: { type: 'string' } }
  });
  const rows = [];
  const finalKind = passive ? 'shadow' : 'suggestion';
  const store = await mkdtemp(join(tmpdir(), 'reflexloop-demo-'));
  let browser, memory;
  try {
    memory = createMotorObserver({
      app: 'offline-canvas', goal: 'Enable the preview', store,
      python: process.env.REFLEXLOOP_PYTHON || 'python3'
    });
    await memory.status(); // fail early if the Python installation is missing
    browser = await chromium.launch({ headless: true });
    const viewport = { width: 480, height: 280 };
    const page = await browser.newPage({ offline: true, serviceWorkers: 'block',
      viewport, deviceScaleFactor: 2 });
    await page.setContent('<style>body{margin:0;background:#eff2f3}</style><canvas width="480" height="280"></canvas>');
    await page.evaluate(() => {
      const canvas = document.querySelector('canvas'), ctx = canvas.getContext('2d');
      let center;
      window.clicks = 0;
      window.reset = ({ x, y }) => {
        center = { x, y };
        window.enabled = false;
        draw();
      };
      function draw() {
        ctx.fillStyle = '#eff2f3';
        ctx.fillRect(0, 0, 480, 280);
        ctx.fillStyle = '#132a45';
        ctx.fillRect(0, 0, 480, 46);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(20, 13, 72, 19);
        ctx.fillRect(20, 75, 440, 165);
        ctx.fillStyle = '#385373';
        ctx.fillRect(60, 132, 40, 36);
        ctx.fillStyle = window.enabled ? '#008a55' : '#982167';
        ctx.beginPath();
        ctx.arc(center.x, center.y, 18, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.moveTo(center.x - 6, center.y - 9);
        ctx.lineTo(center.x + 10, center.y);
        ctx.lineTo(center.x - 6, center.y + 9);
        ctx.closePath();
        ctx.fill();
      }
      canvas.onclick = e => {
        window.clicks++;
        if (Math.hypot(e.offsetX - center.x, e.offsetY - center.y) <= 18) {
          window.enabled = !window.enabled;
          draw();
        }
      };
    });

    let episode, latest, before;
    const capture = async () => {
      const png = await page.screenshot();
      if (report && !before) before = png;
      return { png, windowId: page, ...viewport };
    };
    const click = memory.wrapClick({
      episode: () => episode, capture,
      click: page.mouse.click.bind(page.mouse),
      // Test host alone can check the actual application effect.
      ...(passive ? {} : { verify: () => page.evaluate(() => window.enabled === true) }),
      onObservation: event => { latest = event; }
    });
    // Layout and labels belong to this tiny fixture and its script. The actor
    // supplies its own clicks. Their coordinates never enter predict().
    for (const [i, x] of [194, 268, 214, 298].entries()) {
      const y = i % 2 === 0 ? 148 : 168;
      episode = 'task-' + (i + 1);
      await page.evaluate(point => window.reset(point), { x, y });
      latest = before = undefined;
      await click(x, y);
      assert.equal(await page.evaluate(() => window.enabled), true);
      assert.equal(latest.recorded, true, latest.reason);
      assert.equal(latest.result.prior, true);
      assert.equal(latest.result.learned, true);
      const { kind, x: px, y: py } = latest.prediction;
      assert.equal(kind, ['abstain', 'shadow', 'shadow', finalKind][i]);
      if (report) rows.push({ png: before, prediction: latest.prediction, actual: { x: x*2, y: y*2 } });
      if (i > 0) assert.ok(Math.hypot(px - x * 2, py - y * 2) <= 2);
      console.log(episode, kind, 'predicted PNG pixels', px ?? '-', py ?? '-',
        'observed PNG pixels', x * 2, y * 2, 'learned', latest.result.learned);
    }
    // A fifth, unseen screen gets a prediction only. The agent did not click.
    await page.evaluate(point => window.reset(point), { x: 238, y: 132 });
    const { png } = await capture();
    const prediction = await memory.predict(png);
    const status = await memory.status();
    console.log('Unclicked preview', prediction, status);
    assert.equal(prediction.kind, finalKind);
    assert.equal(status.suggestions, passive ? 0 : 1);
    assert.ok(Math.hypot(prediction.x - 476, prediction.y - 264) <= 2);
    assert.equal(status.inputControl, false);
    assert.equal(status.observations, 4);
    assert.equal(await page.evaluate(() => window.enabled), false);
    assert.equal(await page.evaluate(() => window.clicks), 4);
    if (report) {
      rows.push({ png, prediction, target: { x: 476, y: 264 } });
      await writeFile(report, reportHtml(rows, passive), { flag: 'wx' });
    }
  } finally {
    try { await memory?.close(); }
    finally {
      try { await browser?.close(); }
      finally { await rm(store, { recursive: true, force: true }); }
    }
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
