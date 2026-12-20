'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {MotorGain} = require('../src/motor-gain.js');

test('a verified correct forecast closes half the gap to full preparation', () => {
  const m = new MotorGain();
  const from = [10, 20], guess = [18, 8];
  assert.equal(m.gain(), 0);
  const first = m.plan(from, guess);
  assert.deepEqual(first, {from, guess, gain: 0, point: from});
  assert.equal(m.feedback(first, guess), 0.5);
  const second = m.plan(from, guess);
  assert.deepEqual(second.point, [14, 14]);
  assert.equal(m.feedback(second, guess), 0.75);
  assert.deepEqual(m.plan(from, guess).point, [16, 11]);
});

test('only the signed projection matters, independent of scale and orthogonal error', () => {
  const m = new MotorGain();
  // d=(6,8) and y-p=(7,1) have dot product 50. The perpendicular
  // component (4,-3) is invisible to all choices of scalar gain.
  assert.equal(m.feedback(m.plan([12, 12], [18, 20]), [19, 13]), 0.25);
  assert.equal(m.feedback(m.plan([0, 0], [60, 80]), [30, 40]), 0.375);
  assert.equal(m.feedback(m.plan([10, 0], [16, 8]), [18, -6]), 0.1875);
  assert.equal(m.feedback(m.plan([8, 0], [16, 0]), [0, 0]), 0);
});

test('clip after the update, including a target beyond the guessed endpoint', () => {
  const m = new MotorGain();
  assert.equal(m.feedback(m.plan([0, 0], [4, 0]), [6, 0]), 0.75);
  assert.equal(m.feedback(m.plan([0, 0], [4, 0]), [6, 0]), 1);
  assert.equal(m.feedback(m.plan([4, 0], [8, 0]), [2, 0]), 0.25);
  assert.equal(m.feedback(m.plan([4, 0], [8, 0]), [0, 0]), 0);
});

test('zero direction commits once without changing gain, rounding never trains the model', () => {
  const m = new MotorGain();
  m.feedback(m.plan([0, 0], [1, 0]), [1, 0]);
  const zero = m.plan([2.125, -1.625], [2.125, -1.625]);
  assert.deepEqual(zero.point, [2, -2]);
  assert.equal(m.feedback(zero, [100, 100]), 0.5);
  assert.throws(() => m.feedback(zero, [2, 2]));
  const near = m.plan([0, 0], [1, 1]);
  assert.deepEqual(near.point, [1, 1]);
  assert.equal(m.feedback(near, [1, 1]), 0.75);
});

test('ticket and coordinates are immutable snapshots, with only one outstanding ticket', () => {
  const m = new MotorGain();
  const from = [1, 2], guess = [9, 10];
  const ticket = m.plan(from, guess);
  from.fill(0);
  guess.reverse();
  assert.deepEqual(ticket, {from: [1, 2], guess: [9, 10], gain: 0, point: [1, 2]});
  for (const value of [ticket, ticket.from, ticket.guess, ticket.point]) assert.ok(Object.isFrozen(value));
  assert.throws(() => { ticket.point[0] = 7; });
  assert.throws(() => m.plan([1, 2], [9, 10]));
  assert.equal(m.feedback(ticket, [9, 10]), 0.5);
});

test('copies, foreign tickets, cancellation, repeats, clear, and delayed feedback cannot teach', () => {
  const m = new MotorGain();
  const from = [0, 0], guess = [8, 8];
  const first = m.plan(from, guess);
  m.feedback(first, guess);
  const dropped = m.plan(from, guess);
  m.cancel(dropped);
  assert.equal(m.gain(), 0.5);
  const current = m.plan(from, guess);
  for (const stale of [null, undefined, first, dropped, {...current}, structuredClone(current),
    new MotorGain().plan(from, guess)]) {
    assert.throws(() => m.feedback(stale, guess));
    assert.throws(() => m.cancel(stale));
    assert.equal(m.gain(), 0.5);
  }
  m.clear();
  assert.equal(m.gain(), 0);
  assert.throws(() => m.cancel(null));
  const next = m.plan(from, guess);
  assert.throws(() => m.feedback(current, guess));
  assert.equal(m.feedback(next, guess), 0.5);
  assert.throws(() => m.feedback(next, from));
  assert.equal(m.gain(), 0.5);
});

test('bad coordinates never create a ticket or retire a valid one', () => {
  const m = new MotorGain();
  const from = [1, 1], guess = [2, 2];
  const malformed = [null, {}, '10', [1], [2, 3, 4], [, 0], [undefined, 8], [42, NaN],
    [Infinity, 3], ['1', 1], [1, Number.MAX_VALUE], new Float64Array([1, 1])];
  for (const bad of malformed) {
    assert.throws(() => m.plan(bad, guess));
    assert.throws(() => m.plan(from, bad));
  }
  const t = m.plan(from, guess);
  for (const bad of malformed) assert.throws(() => m.feedback(t, bad));
  assert.equal(m.feedback(t, guess), 0.5);
  const tiny = m.plan([0, 0], [Number.MIN_VALUE, 0]);
  assert.throws(() => m.feedback(tiny, guess), RangeError);
  m.cancel(tiny);
  assert.equal(m.gain(), 0.5);
});
