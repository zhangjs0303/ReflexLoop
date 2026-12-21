'use strict';

const {describe, before, after, test} = require('node:test');
const assert = require('node:assert/strict');
const {execFileSync, spawnSync} = require('node:child_process');
const {mkdtempSync, rmSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');

describe('local Vision OCR', {skip: process.platform !== 'darwin'}, () => {
  let dir, binary, env;
  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'reflex-ocr-'));
    binary = join(dir, 'ocr');
    env = {...process.env, TMPDIR: dir};
    execFileSync('xcrun', [
      'swiftc', '-module-cache-path', join(dir, 'modules'),
      join(__dirname, '..', 'local-ocr.swift'), '-o', binary
    ], {env, timeout: 120000});
  });
  after(() => { if (dir) rmSync(dir, {recursive: true}); });

  function run(input) {
    const result = spawnSync(binary, [], {env, input, encoding: 'utf8', timeout: 30000});
    assert.ifError(result.error);
    return result;
  }

  test('recognizes English and Chinese in top-left image pixels', async () => {
    const {chromium} = require('playwright');
    const browser = await chromium.launch({headless: true});
    let png;
    try {
      const page = await browser.newPage({
        viewport: {width: 800, height: 360}, deviceScaleFactor: 2,
        offline: true, serviceWorkers: 'block'
      });
      await page.setContent(`
        <style>div {position:absolute; font:bold 56px/72px Arial, "PingFang SC", sans-serif}</style>
        <div style="top:28px; left:40px">ORANGE</div>
        <div style="top:236px; left:430px">中文测试</div>
      `);
      png = await page.screenshot({type: 'png'});
    } finally {
      await browser.close();
    }
    const result = run(png);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    const frame = JSON.parse(result.stdout);
    assert.deepEqual(Object.keys(frame).sort(), ['height', 'lines', 'width']);
    assert.equal(frame.width, 1600);
    assert.equal(frame.height, 720);
    for (const line of frame.lines) {
      assert.deepEqual(Object.keys(line).sort(), ['confidence', 'height', 'text', 'width', 'x', 'y']);
      assert.equal(typeof line.text, 'string');
      assert.ok(Number.isFinite(line.confidence) && line.confidence >= 0 && line.confidence <= 1);
      assert.ok([line.x, line.y, line.width, line.height].every(Number.isInteger));
      assert.ok(line.x >= 0 && line.width > 0 && line.x + line.width <= frame.width);
      assert.ok(line.y >= 0 && line.height > 0 && line.y + line.height <= frame.height);
    }
    // Allow OS-specific differences in OCR spacing and glyph boundaries.
    for (const [text, x, y] of [['ORANGE', 320, 128], ['中文测试', 1084, 544]]) {
      const line = frame.lines.find(item => item.text.replace(/\s/g, '') === text);
      assert.ok(line, JSON.stringify(frame));
      assert.ok(Math.abs(line.x + line.width / 2 - x) < 48);
      assert.ok(Math.abs(line.y + line.height / 2 - y) < 36);
    }
  });

  test('rejects malformed, concatenated and oversized PNG inputs with one error code', () => {
    function reject(input, code) {
      const result = run(input);
      assert.equal(result.status, 1);
      assert.equal(result.stdout, '');
      assert.equal(result.stderr, code + '\n');
    }
    // Synthetic one-pixel grayscale PNG, and an IDAT with valid CRC but invalid deflate.
    const header = '89504e470d0a1a0a0000000d49484452000000010000000108000000003a7e9b55';
    const end = '0000000049454e44ae426082';
    const pixel = Buffer.from(header + '0000000a49444154789c63f80f0001010100b138f614' + end, 'hex');
    const corrupt = Buffer.from(header + '000000044944415400000000ea23e707' + end, 'hex');
    for (const bytes of [Buffer.alloc(0), Buffer.from('hello'), pixel.subarray(0, -1),
      Buffer.concat([pixel, pixel]), corrupt]) {
      reject(bytes, 'invalid_png');
    }
    for (const [width, height] of [[8193, 1], [4096, 4096]]) {
      const large = Buffer.from(pixel);
      large.writeUInt32BE(width, 16);
      large.writeUInt32BE(height, 20);
      reject(large, 'image_too_large');
    }
    reject(Buffer.alloc(8 * 1024 * 1024 + 1), 'image_too_large');
  });
});
