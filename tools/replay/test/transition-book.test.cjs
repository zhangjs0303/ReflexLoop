'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');
const {createTransitionBook} = require('../transition-book.cjs');
const script = readFileSync(require.resolve('../transition-book.cjs'), 'utf8');
const silent = {expected:null, verdict:'none', next:null, support:0, order:0};

function observe(book, ...ids) {
  book.gap();
  return ids.map(id => book.visit(id));
}

test('the first two examples cannot score themselves, even on a self loop', () => {
  const b = createTransitionBook();
  assert.deepEqual(b.visit(64), silent);
  assert.deepEqual(b.visit(64), silent);
  assert.deepEqual(b.visit(64), {...silent, support:1});
  const first = b.visit(64);
  assert.deepEqual(first, {...silent, next:64, support:2, order:2});
  assert.ok(Object.isFrozen(first));
  assert.throws(() => { first.next = 1; }, TypeError);
  assert.deepEqual(b.visit(64), {expected:64, verdict:'hit', next:64, support:3, order:2});
});

test('a gap cancels pending credit and prevents cross-boundary training without erasing evidence', () => {
  const b = createTransitionBook();
  for (let i = 0; i < 2; i++) {
    observe(b, 5);
    observe(b, 6, 7);
  }
  assert.deepEqual(observe(b, 5)[0], silent);
  assert.deepEqual(observe(b, 6)[0], {...silent, next:7, support:2, order:1});
  assert.deepEqual(observe(b, 7)[0], silent);
  b.gap(); b.gap();
  assert.equal(b.visit(6).next, 7);
  assert.equal(b.visit(7).verdict, 'hit');
  assert.deepEqual(createTransitionBook().visit(6), silent);
});

test('an unseen or once-seen pair cannot borrow even unanimous one-step evidence', () => {
  const b = createTransitionBook();
  observe(b, 1, 2, 3);
  observe(b, 1, 2, 3);
  assert.equal(observe(b, 2)[0].next, 3);
  assert.deepEqual(observe(b, 4, 2)[1], silent);
  b.visit(3);
  assert.deepEqual(observe(b, 4, 2)[1], {...silent, support:1});
  assert.deepEqual(b.visit(3), silent);
  assert.deepEqual(observe(b, 4, 2)[1], {expected:2, verdict:'hit', next:3, support:2, order:2});
});

test('one-step ambiguity stays silent while two independent pairs can each predict', () => {
  const b = createTransitionBook();
  for (let i = 0; i < 3; i++) observe(b, 1, 2, 3);
  for (let i = 0; i < 2; i++) observe(b, 4, 2, 5);
  assert.deepEqual(observe(b, 2)[0], {...silent, support:3});
  assert.equal(observe(b, 1, 2, 3)[2].verdict, 'hit');
  assert.equal(observe(b, 4, 2, 5)[2].verdict, 'hit');
  assert.deepEqual(observe(b, 9, 2)[1], silent);
});

test('one contradiction vetoes the pair and the one-step majority permanently', () => {
  const b = createTransitionBook();
  observe(b, 1, 2, 3);
  observe(b, 1, 2, 3);
  const miss = observe(b, 1, 2, 4)[2];
  assert.deepEqual(miss, {...silent, expected:3, verdict:'miss'});
  for (let i = 0; i < 6; i++) {
    const [, decision, settled] = observe(b, 1, 2, 4);
    assert.deepEqual(decision, {...silent, expected:2, verdict:'hit', support:Math.max(2, 1+i)});
    assert.equal(settled.verdict, 'none');
  }
  assert.deepEqual(observe(b, 2)[0], {...silent, support:7});
});

test('bad ids cannot consume the pending prediction or alter a counter', () => {
  const b = createTransitionBook();
  observe(b, 64, 1); observe(b, 64, 1);
  assert.equal(observe(b, 64)[0].next, 1);
  for (const id of [undefined, null, -1, 0, 65, 1.1, NaN, Infinity, true, '1', 1n, [1], {}])
    assert.throws(() => b.visit(id), RangeError);
  assert.deepEqual(b.visit(1), {...silent, expected:1, verdict:'hit'});
  assert.deepEqual(observe(b, 64)[0], {...silent, next:1, support:3, order:1});
});

test('plain scripts expose one factory; all 64 + 4096 contexts reuse bounded counters', () => {
  const allocated = [];
  class Counter extends Uint32Array {
    constructor(n) { super(n); allocated.push(this); }
  }
  const sandbox = {Uint32Array:Counter};
  vm.runInNewContext(script, sandbox);
  assert.deepEqual(Object.keys(sandbox).sort(), ['Uint32Array','createTransitionBook']);
  const b = sandbox.createTransitionBook();
  assert.deepEqual(Object.keys(b).sort(), ['gap','visit']);
  assert.equal(allocated.length, 0);
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 1; i <= 64; i++) for (let j = 1; j <= 64; j++) {
      const [, prediction, actual] = observe(b, i, j, 64);
      assert.equal(prediction.support, pass);
      assert.equal(prediction.next, pass === 2 ? 64 : null);
      assert.equal(actual.verdict, pass === 2 ? 'hit' : 'none');
    }
    assert.equal(allocated.length, 64 + 64*64);
  }
  assert.ok(allocated.every(row => row.length === 64));
  // Simulate a full counter without billions of events. Wrapping to zero
  // could erase a previously observed contradiction.
  const c = sandbox.createTransitionBook();
  observe(c, 1, 2);
  allocated.at(-1)[1] = 0xffffffff;
  observe(c, 1, 2);
  observe(c, 1, 3);
  observe(c, 1, 3);
  assert.deepEqual({...observe(c, 1)[0]}, {...silent, support:0xffffffff});
});
