// Transport tests with no desktop, provider, filesystem persistence or Python dependency.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough, Writable } = require('node:stream');
const cp = require('node:child_process');
const { createMotorObserver } = require('../../examples/motor.cjs');

const options = { app: 'canvas', goal: 'Select preview', store: './test memory' };
const red = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAIAAABxZ0isAAAAEklEQVR4nGP8z4AdMOEQp4sEAJiFAQtsMIKbAAAAAElFTkSuQmCC', 'base64');
const blue = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAIAAABxZ0isAAAAFElEQVR4nGNkYPjPgA0wYRWlkwQAlocBCyQOisYAAAAASUVORK5CYII=', 'base64');
const small = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAEklEQVR4nGNkaGCAAyYEE40DABMcAIZqSepXAAAAAElFTkSuQmCC', 'base64');
const snap = (png = red, windowId = 'page', width = 4) => ({ png, width, height: 3, windowId });
const prediction = { kind: 'shadow', x: 1, y: 1, score: 1, radius: 1, reason: 'visual-history' };
const observation = { before: red, after: blue, x: 1, y: 1, episode: 'trial' };

function transport(t, respond, overrides) {
  const messages = [];
  const calls = t.mock.method(cp, 'spawn', () => {
    const proc = new EventEmitter();
    proc.stdout = new PassThrough();
    proc.kill = () => {
      if (proc.exitCode == null && !proc.signalCode) {
        proc.signalCode = 'SIGKILL';
        proc.emit('close');
      }
      return true;
    };
    proc.stdin = new Writable({
      write(chunk, _, cb) {
        assert.equal(chunk.at(-1), 10);
        const item = JSON.parse(chunk.toString());
        messages.push(item);
        const reply = obj => proc.stdout.write(JSON.stringify(obj) + '\n');
        if (respond) respond(item, proc, reply);
        else reply({ ok: true, result: item.op === 'predict' ? prediction :
          item.op === 'status' ? { patterns: 0 } : { prior: true, learned: true, prediction } });
        cb();
      }
    });
    proc.stdin.once('finish', () => { proc.exitCode = 0; proc.emit('close'); });
    return proc;
  });
  const memory = createMotorObserver({ ...options, ...overrides });
  t.after(() => memory.close());
  return { memory, messages, calls };
}

test('lazy local JSONL worker, explicit arguments and idempotent shutdown', async t => {
  const { memory, messages, calls } = transport(t, undefined, { python: '/test venv/bin/python' });
  assert.equal(calls.mock.callCount(), 0);
  assert.deepEqual(await memory.status(), { patterns: 0 });
  assert.deepEqual(await memory.predict(red), prediction);
  const [bin, args, opts] = calls.mock.calls[0].arguments;
  assert.equal(bin, '/test venv/bin/python');
  assert.deepEqual(args.slice(0, -1), ['-I','-u','-m','reflexloop','motor','serve',
    '--app', options.app, '--goal', options.goal, '--store']);
  assert.ok(args.at(-1).endsWith('test memory'));
  assert.equal(opts.shell, false);
  assert.deepEqual(opts.stdio, ['pipe', 'pipe', 'ignore']);
  assert.equal(calls.mock.callCount(), 1);
  assert.deepEqual(messages, [{ op: 'status' }, { op: 'predict', png: red.toString('base64') }]);
  await memory.close();
  await memory.close();
  await assert.rejects(memory.status(), { code: 'motor-closed' });
});

test('invalid frame, episode, point and verdict rejected before any worker launch', async t => {
  const { memory, calls } = transport(t);
  for (const arg of [{ x: -1 }, { y: 6 }, { x: 8 }, { x: 1.5 }, { after: small },
    { episode: 'x\n' }, { episode: '' }, { episode: 'a'.repeat(161) }, { outcome: true }]) {
    await assert.rejects(memory.observe({ ...observation, ...arg }));
  }
  await assert.rejects(memory.predict(Buffer.from('junk')));
  await assert.rejects(memory.predict(Buffer.alloc(12 * 1024 * 1024 + 1)));
  assert.equal(calls.mock.callCount(), 0);
});

test('pre-action prediction contains no click, DPR conversion and stable private capture', async t => {
  const { memory, messages } = transport(t);
  const events = [];
  const pixels = Buffer.from(red);
  let clicks = 0;
  const host = { method: memory.wrapClick({
    capture: () => snap(pixels), episode: () => 'round-one',
    click(x, y, settings) {
      assert.equal(this, host);
      assert.deepEqual([x, y, settings], [1.75, 2.1, { button: 'left' }]);
      assert.deepEqual(messages, [{ op: 'predict', png: red.toString('base64') }]);
      clicks++;
      pixels[30] ^= 1;
      return 17;
    },
    onObservation: e => events.push(e)
  }) };
  assert.equal(await host.method(1.75, 2.1, { button: 'left' }), 17);
  assert.equal(clicks, 1);
  assert.deepEqual(messages[1], { op: 'observe', before: red.toString('base64'),
    x: 3, y: 4, after: pixels.toString('base64'), outcome: 'unknown', episode: 'round-one' });
  assert.equal(events[0].recorded, true);
  assert.deepEqual(events[0].prediction, prediction);
});

test('only independent Boolean verdicts become verified or rejected', async t => {
  const { memory, messages } = transport(t);
  let count = 0;
  for (const v of [true, false, undefined, 'true', 1]) {
    const act = memory.wrapClick({ capture: () => snap(), episode: 'trial',
      click: () => ++count, verify: () => v, onObservation: () => { throw Error(); } });
    await act(1, 2);
  }
  assert.equal(count, 5);
  assert.deepEqual(messages.filter(v => v.op === 'observe').map(v => v.outcome),
    ['verified', 'rejected', 'unknown']);
});

test('failed or uncertain input is not submitted or dispatched twice', async t => {
  const { memory, messages } = transport(t);
  const problem = Error('host rejected');
  const act = memory.wrapClick({ capture: () => snap(), episode: 'trial',
    click() { throw problem; }, verify: () => true });
  await assert.rejects(act(0, 0), e => e === problem);
  for (const result of [false, { ok: false }]) {
    const other = memory.wrapClick({ capture: () => snap(), episode: 'trial',
      click: () => result, verify: () => true });
    assert.equal(await other(0,0), result);
  }
  assert.deepEqual(messages.map(m => m.op), ['predict', 'predict', 'predict']);
});

test('overlapping calls, window switches, resizing, task drift and other gestures skip learning', async t => {
  const { memory, messages } = transport(t);
  let post = snap(blue), active = false, episode = 'trial', calls = 0;
  const click = memory.wrapClick({ capture: () => active ? post : snap(),
    episode: () => episode, click() { calls++; active = true; } });
  for (post of [snap(blue, 'foreign'), snap(small), snap(blue, 'page', 3)]) {
    active = false;
    await click(1, 1);
  }
  active = false;
  await click(1, 1, { button: 'right' });
  await click(1, 1, { clickCount: 2 });
  await click(-1, 1);
  const drift = memory.wrapClick({ capture: () => snap(), click() { calls++; episode = 'other'; },
    episode: () => episode });
  await drift(1, 1);
  active = false;
  await Promise.all([click(1, 1), click(2, 1)]);
  assert.equal(calls, 9);
  assert.equal(messages.filter(r => r.op === 'observe').length, 0);
});

test('timeout and broken response retire bridge, leave host result untouched', async t => {
  for (const reply of [() => {}, (_, proc) => proc.stdout.write('not json\n'),
    (_, proc) => proc.stdout.write('{}\n{}\n'), (_, proc) => proc.kill()]) {
    await t.test('single dispatch', async inner => {
      const { memory, messages } = transport(inner, reply, { timeoutMs: 50 });
      let count = 0, event;
      const click = memory.wrapClick({ capture: () => snap(), episode: 'trial',
        click: () => ++count, onObservation: e => { event = e; } });
      assert.equal(await click(1, 2), 1);
      assert.equal(event.recorded, false);
      assert.equal(count, 1);
      assert.equal(messages.length, 1);
      await assert.rejects(memory.status(), { code: 'motor-closed' });
    });
  }
});

test('concurrent calls cannot overtake an earlier host click waiting for capture', async t => {
  const { memory, messages } = transport(t);
  let release;
  const frame = new Promise(resolve => { release = resolve; });
  const calls = [];
  const act = memory.wrapClick({ capture: () => frame, episode: 'trial',
    click: x => { calls.push(x); return x; } });
  const first = act(1, 1);
  const second = act(2, 1);
  release(snap());
  assert.deepEqual(await Promise.all([first, second]), [1, 2]);
  assert.deepEqual(calls, [1, 2]);
  assert.deepEqual(messages, []);
});

test('observation error cannot change delivered action, even when the listener throws', async t => {
  const { memory, messages } = transport(t, (msg, proc, reply) => {
    if (msg.op === 'predict') reply({ ok: true, result: prediction });
    else reply({ ok: false, error: 'store-full' });
  });
  let calls = 0, event;
  const act = memory.wrapClick({ episode: 'trial', capture: () => snap(), click: () => ++calls,
    onObservation: e => { event = e; throw Error(); } });
  assert.equal(await act(1, 2), 1);
  assert.equal(event.recorded, false);
  assert.equal(event.reason, 'store-full');
  assert.deepEqual(messages.map(m => m.op), ['predict', 'observe']);
});

test('bad capture or unavailable Python never steals the host click', async t => {
  const memory = createMotorObserver({ ...options, python: '/nonexistent/reflexloop/python' });
  t.after(() => memory.close());
  let calls = 0;
  for (const capture of [() => { throw { code: { startsWith: 42 } }; }, () => snap()]) {
    const host = memory.wrapClick({ episode: 'trial', capture, click: () => ++calls });
    await host(0, 0);
  }
  assert.equal(calls, 2);
});
