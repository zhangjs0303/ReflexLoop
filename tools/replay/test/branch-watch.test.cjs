'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');
const {createBranchWatch} = require('../branch-watch.cjs');
const {createScreenSequence} = require('../screen-sequence.cjs');

// Each segment starts with a discontinuity. The event count and time are
// continuous, exactly as in screen-sequence after gap().
function stream(watch) {
  let index = 0;
  return (...ids) => ids.map((id, i) =>
    watch.observe({index:++index, atMs:index*400, id, from:i ? ids[i-1] : null}));
}

test('the second outcome can flag a branch even before the forecaster has guessed', () => {
  const seq = createScreenSequence(), watch = createBranchWatch();
  let atMs = 0;
  function view(tone) {
    const rgba = new Uint8Array(128*72*4).fill(tone);
    for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
    let event;
    for (let i = 0; i < 4; i++, atMs += 100) {
      event = seq.observe({atMs, rgba}).event;
      if (i < 3) assert.equal(event, null);
    }
    return {event, branch:watch.observe(event)};
  }
  for (const tone of [0,80,160,0,80]) {
    assert.equal(view(tone).branch, null);
    assert.equal(watch.peek(), null);
  }
  const {event, branch} = view(240);
  assert.equal(event.verdict, 'none');
  assert.deepEqual(branch, {a:1,b:2,prior:3,actual:4,priorIndex:3,index:6,
    priorMs:1100,atMs:2300,repetitions:1});
  assert.equal(watch.peek(), null); // The current pair is now 2,4.
  seq.gap();
  assert.equal(view(0).branch, null);
  assert.equal(watch.peek(), null);
  const again = view(80);
  assert.equal(again.event.next, null);
  assert.equal(again.branch, null);
  assert.equal(watch.peek(), branch); // Available before observing the successor.
  assert.equal(view(160).branch, null);
  assert.equal(watch.peek(), null);
});

test('only the first conflict is reported, against the latest prior occurrence', () => {
  const watch = createBranchWatch(), send = stream(watch);
  assert.ok(Object.isFrozen(watch));
  for (let i = 0; i < 3; i++) assert.deepEqual(send(64,1,4), [null,null,null]);
  const branch = send(64,1,7)[2];
  assert.deepEqual(branch, {a:64,b:1,prior:4,actual:7,priorIndex:9,index:12,
    priorMs:3600,atMs:4800,repetitions:3});
  assert.ok(Object.isFrozen(branch));
  assert.throws(() => { branch.actual = 6; }, TypeError);
  for (const c of [8,7,4,5]) assert.deepEqual(send(64,1,c), [null,null,null]);
  send(64,1);
  assert.equal(watch.peek(), branch);
  send(1);
  assert.equal(watch.peek(), null);
  watch.reset();
  assert.equal(watch.peek(), null);
  const fresh = stream(watch);
  assert.deepEqual(fresh(64,1,7), [null,null,null]);
  assert.equal(fresh(64,1,4)[2].prior, 7);
  assert.equal(branch.prior, 4);
});

test('neither side of a gap contributes a missing edge, and pairs are ordered', () => {
  const watch = createBranchWatch(), send = stream(watch);
  send(1,2,3);
  send(1,2);
  assert.deepEqual(send(4), [null]);        // Missing second edge.
  send(1);
  assert.deepEqual(send(2,5), [null,null]); // Missing first edge.
  assert.deepEqual(send(4,2,6), [null,null,null]);
  assert.deepEqual(send(2,1,7), [null,null,null]);
  send(1,2);
  assert.equal(watch.peek(), null);
  const conflict = send(1,2,8)[2];
  assert.equal(conflict.priorIndex, 3);
  assert.equal(conflict.repetitions, 1);
  send(2,1);
  assert.equal(watch.peek(), null);
  send(1,2);
  assert.equal(watch.peek(), conflict);
});

test('bad events cannot change the suffix, consume a slot, or train a transition', () => {
  const watch = createBranchWatch();
  const first = {index:1,atMs:0,id:1,from:null};
  assert.throws(() => watch.observe({...first,from:1}));
  assert.throws(() => watch.observe({...first,atMs:-1}));
  watch.observe(first);
  watch.observe({index:2,atMs:25,id:2,from:1});
  const row = {index:3,atMs:100,id:4,from:2};
  for (const bad of [null, undefined, [], {}, 1, '1', first,
    ...[0,2,4,'3',3.1,NaN].map(index => ({...row,index})),
    ...[24,25,25.5,Infinity,'101',Number.MAX_SAFE_INTEGER+1].map(atMs => ({...row,atMs})),
    ...[0,65,2.4,NaN,'3',true].map(id => ({...row,id})),
    ...[undefined,1,0,'2'].map(from => ({...row,from})),
    {...row,get id() { throw Error('accessor'); }}, Object.create(row)]) {
    assert.throws(() => watch.observe(bad), /invalid-branch-event/);
    assert.equal(watch.peek(), null);
  }
  assert.equal(watch.observe({...row,id:3,get next() { throw Error('forecast read'); }}), null);
  watch.observe({index:4,atMs:101,id:1,from:3});
  watch.observe({index:5,atMs:102,id:2,from:1});
  const result = watch.observe({index:6,atMs:103,id:4,from:2});
  assert.equal(result.prior, 3);
  assert.equal(result.repetitions, 1);
});

test('the browser factory indexes every ordered pair independently', () => {
  const scope = {};
  vm.runInNewContext(readFileSync(require.resolve('../branch-watch.cjs'),'utf8'), scope);
  assert.deepEqual(Object.keys(scope), ['createBranchWatch']);
  const watch = scope.createBranchWatch(), send = stream(watch);
  assert.deepEqual(Object.keys(watch).sort(), ['observe','peek','reset']);
  for (let a = 1; a <= 64; a++) for (let b = 1; b <= 64; b++) send(a,b,1);
  for (let a = 1; a <= 64; a++) for (let b = 1; b <= 64; b++) {
    const hit = send(a,b,64)[2];
    assert.deepEqual([hit.a, hit.b, hit.prior, hit.actual], [a,b,1,64]);
    send(a,b);
    assert.equal(watch.peek(), hit);
  }
});
