'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { existsSync } = require('node:fs');
const { PNG } = require('pngjs');
const { chromium } = require('playwright');
const { renderJournal } = require('../examples/teach/tiles-journal.cjs');

function picture(color, width = 1000) {
  const png = new PNG({ width, height: 850 });
  png.data.fill(color);
  return PNG.sync.write(png);
}

const before = picture(51), first = picture(125), after = picture(255);
const row = {
  board: 'A', round: 1, source: 'manual', status: 'ok', action: [2, 3, 3, 3],
  cleared: 9, added: 1, known: 1, elapsedMs: 810, before, first, after,
};
const stopped = {
  ...row, board: 'B', round: 2, source: 'model', status: 'stopped',
  action: null, cleared: 0, added: 0, first: null, after: null,
};
const traced = {
  ...row, known: 3, added: 0, source: 'local', trace: { mode: 'assist', checked: 2, hit: 2 },
};
const miss = {
  ...stopped, known: 3, source: 'local', status: 'miss', trace: { mode: 'run', checked: 3, hit: null },
};
const motion = {
  from: [412, 360], guess: [587.75, 360.25], point: [500, 360], gain: 0.5, count: 4, actual: [588, 360],
};

test('journal exports only allowed fields and standalone PNGs with no network access', () => {
  const secret = '/private/path</script><script>alert(1)</script>';
  const action = [...row.action];
  action.toJSON = () => secret;
  const record = { ...row, action, path: secret, before: Buffer.concat([before, Buffer.from(secret)]) };
  const html = renderJournal([record, stopped]);
  assert.match(html, /default-src 'none'; connect-src 'none'; img-src data:; script-src 'sha256-/);
  assert.doesNotMatch(html, /https?:|\bfetch\(|private\/path|localStorage/);
  const { images, entries } = JSON.parse(html.match(/type="application\/json">([^<]*)<\/script>/)[1]);
  assert.deepEqual(images, [before, first, after].map(png => png.toString('base64')));
  assert.deepEqual(entries[0], { ...row, before: 0, first: 1, after: 2 });
  assert.deepEqual(entries[1], { ...stopped, before: 0 });
});

test('journal rejects malformed records, broken frame boundaries and excess history', () => {
  for (const invalid of [null, [], new Array(1), Array(61).fill(row)]) {
    assert.throws(() => renderJournal(invalid));
  }
  for (const change of [
    { board: 'D' }, { source: 'constructor' }, { status: '</script>' }, { round: 0 },
    { action: [0, 1, 1, 1] }, { action: [1, 2] }, { action: [1, 1, 2, 8] },
    { known: 4 }, { added: -1 }, { cleared: NaN }, { elapsedMs: 5.5 },
    { before: null }, { after: picture(0, 10) }, { first: first.subarray(0, -1) },
  ]) assert.throws(() => renderJournal([{ ...row, ...change }]));
  assert.doesNotThrow(() => renderJournal(Array(60).fill(row)));
});

test('journal copies only the optional trace fields and separates matching from execution', () => {
  const secret = '/private/path</script><script>alert(1)</script>';
  const html = renderJournal([
    row, { ...traced, trace: { ...traced.trace, note: secret, toJSON: () => secret } },
    { ...stopped, known: 3, source: 'local', trace: traced.trace },
    { ...stopped, known: 3, source: 'local', status: 'invalid', trace: traced.trace },
    { ...traced, status: 'failed', cleared: 0 }, miss,
    { ...stopped, trace: { mode: 'assist', checked: 1, hit: null } },
    { ...stopped, trace: { mode: 'model', checked: 0, hit: null } },
  ]);
  assert.ok(!html.includes(secret));
  const { entries } = JSON.parse(html.match(/type="application\/json">([^<]*)<\/script>/)[1]);
  assert.equal(Object.hasOwn(entries[0], 'trace'), false);
  for (const entry of entries.slice(1, 5)) assert.deepEqual(entry.trace, traced.trace);
  assert.deepEqual(entries[5].trace, miss.trace);
  assert.deepEqual(entries[6].trace, { mode: 'assist', checked: 1, hit: null });
  assert.deepEqual(entries[7].trace, { mode: 'model', checked: 0, hit: null });
});

test('journal rejects impossible searches, matches and source changes', () => {
  for (const trace of [
    null, true, [], {}, { checked: 1, hit: 1 }, { mode: 'one', checked: 1 }, { mode: 'run', hit: 1 },
    { mode: 'constructor', checked: 1, hit: 1 }, { mode: 'one', checked: 4, hit: 4 },
    { mode: 'one', checked: 0, hit: 0 }, { mode: 'run', checked: 2.5, hit: 2.5 },
    { mode: 'assist', checked: '2', hit: 2 }, { mode: 'one', checked: 2, hit: '2' },
    { mode: 'run', checked: 1, hit: 2 }, { mode: 'run', checked: 2, hit: 1 },
    { mode: 'one', checked: 3, hit: null }, { mode: 'model', checked: 2, hit: 2 },
  ]) assert.throws(() => renderJournal([{ ...traced, trace }]));
  for (const record of [
    { ...miss, trace: traced.trace }, { ...miss, trace: { mode: 'run', checked: 2, hit: null } },
    { ...miss, action: row.action }, { ...traced, source: 'manual' }, { ...traced, source: 'model' },
    { ...row, trace: { mode: 'manual', checked: 1, hit: null } },
    { ...stopped, trace: { mode: 'model', checked: 1, hit: null } },
    { ...stopped, trace: { mode: 'assist', checked: 0, hit: null } },
    { ...stopped, trace: { mode: 'run', checked: 1, hit: null } },
    { ...stopped, trace: { mode: 'manual', checked: 0, hit: null } },
  ]) assert.throws(() => renderJournal([record]));
});

test('journal copies only movement coordinates, gain, count and the optional confirmed target', () => {
  const secret = '/private/path</script><script>alert(1)</script>';
  const point = [...motion.point];
  point.toJSON = () => secret;
  const html = renderJournal([
    row, { ...traced, motion: { ...motion, point, path: secret, toJSON: () => secret } },
    { ...traced, motion: { ...motion, gain: 0, point: motion.from, actual: null } },
  ]);
  assert.ok(!html.includes(secret));
  const { entries } = JSON.parse(html.match(/type="application\/json">([^<]*)<\/script>/)[1]);
  assert.equal(Object.hasOwn(entries[0], 'motion'), false);
  assert.deepEqual(entries[1].motion, motion);
  assert.deepEqual(entries[2].motion, { ...motion, gain: 0, point: motion.from, actual: null });
});

test('journal rejects incomplete movement, invalid screen coordinates and out-of-range learning data', () => {
  for (const invalid of [null, false, [], {}, ...Object.keys(motion).map(key => ({ ...motion, [key]: undefined }))]) {
    assert.throws(() => renderJournal([{ ...traced, motion: invalid }]));
  }
  for (const change of [
    { from: [0, -1] }, { from: [0.1, 3] }, { from: [0, 1, 2] }, { guess: [Infinity, 42] },
    { guess: [10, 850] }, { guess: [NaN, 0] }, { guess: ['5', 6] }, { guess: [-0.1, 42] },
    { point: [1000, 0] }, { point: [1, 2.5] }, { point: new Array(2) }, { actual: [1] },
    { actual: [3, 3.5] }, { actual: [3, 850] }, { actual: false },
    { gain: '1' }, { gain: NaN }, { gain: -0.1 }, { gain: 1.1 }, { count: 0 }, { count: 1.5 },
  ]) assert.throws(() => renderJournal([{ ...traced, motion: { ...motion, ...change } }]));
});

test('offline controls follow real records, phases, missing captures and unconfirmed outcomes',
  { skip: !existsSync(chromium.executablePath()) && 'Playwright Chromium unavailable' }, async t => {
    const browser = await chromium.launch({ headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ offline: true, viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', event => errors.push(event.message));
    page.on('console', event => { if (event.type() === 'error') errors.push(event.text()); });
    page.on('request', request => { if (!request.url().startsWith('data:')) errors.push('network'); });
    await page.setContent(renderJournal([row, stopped,
      { ...row, board: 'C', source: 'local', status: 'unknown', action: [8, 8, 7, 8] }]));
    const screen = page.locator('#screen');
    assert.deepEqual(await screen.evaluate(el => [el.naturalWidth, el.naturalHeight]), [1000, 850]);
    assert.equal(await page.textContent('#action'), 'B3 → C3');
    assert.equal(await page.isDisabled('#prev'), true);
    assert.equal(await page.isVisible('#overlay'), true);
    await page.uncheck('#marks');
    assert.equal(await page.isVisible('#overlay'), false);
    await page.check('#marks');
    await page.click('#first');
    assert.equal(await page.isVisible('#overlay'), false);
    assert.equal(await screen.getAttribute('src'), 'data:image/png;base64,' + first.toString('base64'));
    await page.keyboard.press('3');
    assert.equal(await screen.getAttribute('src'), 'data:image/png;base64,' + after.toString('base64'));
    await page.click('#next');
    assert.equal(await page.textContent('#source'), '模型示范');
    assert.equal(await page.isVisible('#warning'), true);
    assert.equal(await page.isDisabled('#first'), true);
    assert.equal(await page.isDisabled('#after'), true);
    await page.keyboard.press('2');
    assert.equal(await screen.getAttribute('src'), 'data:image/png;base64,' + before.toString('base64'));
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.textContent('#action'), 'H8 → G8');
    assert.equal(await page.textContent('#cleared'), '—');
    assert.equal(await page.isVisible('#warning'), true);
    assert.equal(await page.isDisabled('#next'), true);
    await page.keyboard.press('ArrowLeft');
    assert.equal(await page.textContent('#status'), '已停止');
    await page.locator('#history button').first().click();
    assert.equal(await page.textContent('#source'), '手动选格');
    assert.equal(await page.isVisible('#warning'), false);
    assert.equal(await page.locator('#history [aria-current]').count(), 1);
    for (const width of [320, 390, 800, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    assert.deepEqual(errors, []);
  });

test('offline replay shows which move matched, which ones missed and which were never checked',
  { skip: !existsSync(chromium.executablePath()) && 'Playwright Chromium unavailable' }, async t => {
    const browser = await chromium.launch({ headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ offline: true });
    const errors = [];
    page.on('pageerror', event => errors.push(event.message));
    page.on('request', request => { if (!request.url().startsWith('data:')) errors.push('network'); });
    await page.setContent(renderJournal([
      traced, { ...traced, trace: { mode: 'one', checked: 1, hit: 1 } },
      { ...traced, status: 'failed', cleared: 0, trace: { mode: 'run', checked: 3, hit: 3 } },
      miss, { ...row, trace: { mode: 'manual', checked: 0, hit: null } },
      { ...stopped, trace: { mode: 'model', checked: 0, hit: null } },
      { ...stopped, known: 0, trace: { mode: 'assist', checked: 0, hit: null } },
      { ...row, source: 'model', known: 2, trace: { mode: 'assist', checked: 2, hit: null } },
      { ...miss, status: 'unknown', trace: { mode: 'run', checked: 1, hit: null } },
      row,
    ]));
    const trace = () => page.textContent('#trace');
    const next = () => page.keyboard.press('ArrowRight');
    assert.equal(await page.textContent('#source'), '本地复用');
    assert.equal(await trace(), '带练 · 第 1 招未命中，第 2 招命中，后面没查。');
    assert.equal(await page.textContent('#trace strong'), '第 2 招命中');
    assert.match(await page.textContent('#history button[aria-current]'), /本地第 2 招/);
    assert.equal(await page.isVisible('#order'), true);
    for (const width of [320, 390, 800, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
        [...document.querySelectorAll('#history button span, #trace')].every(el => el.scrollWidth <= el.clientWidth)));
    }
    await next();
    assert.equal(await trace(), '复用一手 · 第 1 招命中，后面没查。');
    await next();
    assert.equal(await trace(), '连续复用 · 前 2 招都未命中，第 3 招命中。');
    assert.equal(await page.textContent('#status'), '未消除');
    await next();
    assert.equal(await trace(), '连续复用 · 查了 3 招，都未命中。');
    assert.equal(await page.locator('#trace strong').count(), 0);
    await next();
    assert.equal(await trace(), '自己选格，没查本地招式。');
    await next();
    assert.equal(await trace(), '主动请模型选格，没查本地招式。');
    await next();
    assert.equal(await trace(), '带练 · 招式库为空，转到模型示范。');
    await next();
    assert.equal(await trace(), '带练 · 查了 2 招，都未命中，转到模型示范。');
    await next();
    assert.equal(await trace(), '连续复用 · 第 1 招未命中，后面没查。');
    await next();
    assert.equal(await page.isVisible('#trace'), false);
    assert.equal(await trace(), '');
    assert.equal(await page.isVisible('#order'), false);
    await page.locator('#history button').first().click();
    assert.equal(await page.isVisible('#trace'), true);
    assert.deepEqual(errors, []);
  });

test('offline movement compares the actual stop with the next verified cell and annotates only the first clear',
  { skip: !existsSync(chromium.executablePath()) && 'Playwright Chromium unavailable' }, async t => {
    const browser = await chromium.launch({ headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ offline: true });
    const errors = [];
    page.on('pageerror', event => errors.push(event.message));
    page.on('console', event => { if (event.type() === 'error') errors.push(event.text()); });
    page.on('request', request => { if (!request.url().startsWith('data:')) errors.push('network'); });
    const withMotion = changes => ({ ...traced, motion: { ...motion, ...changes } });
    await page.setContent(renderJournal([
      withMotion({}), withMotion({ actual: [324, 360] }), withMotion({ point: motion.from }),
      withMotion({ gain: 1, point: [588, 360], actual: [500, 448] }),
      withMotion({ gain: 1, guess: [412, 361], point: [412, 361], actual: [500, 360] }),
      withMotion({ actual: null }), withMotion({ point: motion.from, actual: null }), row,
    ]));
    const summary = () => page.textContent('#motion');
    const next = () => page.keyboard.press('ArrowRight');
    assert.match(await summary(), /提前移动。落稳后距下一手第一格 176 → 88 像素，更近/);
    assert.equal(await page.isVisible('#preparation'), false);
    await page.keyboard.press('2');
    assert.equal(await page.isVisible('#route'), false);
    assert.equal(await page.isVisible('#preparation'), true);
    assert.match(await page.textContent('#markLabel'), /标注.*下一手/);
    assert.equal(await page.locator('#travel path').first().getAttribute('d'), 'M412,360L500,360');
    assert.equal(await page.getAttribute('#position', 'transform'), 'translate(500,360)');
    assert.equal(await page.getAttribute('#target', 'transform'), 'translate(588,360)');
    assert.equal(await page.isVisible('#target'), true);
    await page.uncheck('#marks');
    assert.equal(await page.isVisible('#preparation'), false);
    await page.check('#marks');
    for (const width of [320, 390, 800, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    await page.keyboard.press('3');
    assert.equal(await page.isVisible('#overlay'), false);
    await next();
    assert.equal(await page.isVisible('#route'), true);
    assert.equal(await page.isVisible('#preparation'), false);
    assert.match(await summary(), /88 → 176 像素，更远/);
    await next();
    assert.match(await summary(), /鼠标没动.*仍为 176 像素/);
    await next();
    assert.match(await summary(), /提前移动.*仍为 124 像素/);
    await next();
    assert.match(await summary(), /88\.00 → 88\.01 像素，更远/);
    await next();
    assert.equal(await summary(), '消除时鼠标提前移动。下一手第一格未确认。');
    await page.keyboard.press('2');
    assert.equal(await page.isVisible('#position'), true);
    assert.equal(await page.isVisible('#target'), false);
    assert.doesNotMatch(await page.textContent('#markLabel'), /下一手/);
    await next();
    assert.equal(await summary(), '消除时鼠标没动。下一手第一格未确认。');
    await next();
    assert.equal(await page.isVisible('#motion'), false);
    assert.equal(await summary(), '');
    await page.keyboard.press('2');
    assert.equal(await page.isVisible('#overlay'), false);
    assert.deepEqual(errors, []);
  });
