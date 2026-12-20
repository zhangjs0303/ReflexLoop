'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {compile, suggest} = require('../src/episode-pattern.js');
const scope = {scope:'move'};
const demo = () => ({
  id:'first', verified:true, before:[[null, 13, 13]], after:[[13, null, 13]],
  clicks:[[0,1], [0,0]]
});
const teach = changes => compile({...demo(), ...changes}, scope);
const none = {status:'abstain', reason:'none'};
const ambiguous = {status:'abstain', reason:'ambiguous'};
const invalid = {status:'abstain', reason:'invalid'};

test('learns relative changes, preserving order, empty cells and the live palette', () => {
  const record = demo(), pattern = compile(record, scope);
  record.before[0][1] = 40;
  record.clicks.reverse();
  assert.deepEqual(pattern, {id:'first', scope:'move',
    clicks:[[0,0], [0,-1]], cells:[[0,-1,null,0], [0,0,0,null]]});
  const view = [[7,8,9,3], [4,null,-6,0]];
  const result = suggest([pattern], view, scope);
  assert.deepEqual(view[1], [4,null,-6,0]);
  view[0].fill(0);
  assert.deepEqual(result, {status:'candidate', ids:['first'],
    clicks:[[1,2], [1,1]], after:[[7,8,9,3], [4,-6,null,0]]});
  assert.throws(() => { pattern.cells[0][0] = 10; }, TypeError);
  assert.throws(() => { result.after[0][0] = null; }, TypeError);
  assert.throws(() => result.clicks.reverse(), TypeError);
  assert.throws(() => result.ids.push('rogue'), TypeError);
  assert.deepEqual(suggest([{...pattern}], view, scope), invalid);
  assert.deepEqual(suggest([pattern], view, {scope:'different goal'}), none);
});

test('uses one injective binding across both images and retains unchanged clicks', () => {
  const pattern = teach({before:[[7,7,8]], after:[[7,8,7]], clicks:[[0,0],[0,1],[0,0]]});
  const live = [[0,0,-1]];
  const result = suggest([pattern], live, scope);
  assert.deepEqual(result.after, [[0,-1,0]]);
  assert.deepEqual(result.clicks, [[0,0],[0,1],[0,0]]);
  for (const row of [[1,2,3],[1,1,1],[1,1,null],[null,null,2],[1,2]]) {
    assert.deepEqual(suggest([pattern], [row], scope), none);
  }
});

test('requires opt-in for each transform and merges coincident predictions', () => {
  const patterns = [teach({id:'other'}), teach()];
  const col = [[null],[3],[9]];
  assert.deepEqual(suggest(patterns, col, scope), none);
  assert.deepEqual(suggest(patterns, [[3,null]], scope), none);
  assert.deepEqual(suggest(patterns, [[3,null]], {...scope, reflections:true}).clicks, [[0,0],[0,1]]);
  const options = {...scope, rotations:true, reflections:true};
  const match = suggest(patterns, col, options);
  assert.deepEqual(match, {status:'candidate', ids:['first','other'],
    clicks:[[1,0],[0,0]], after:[[3],[null],[9]]});
  assert.deepEqual(suggest(patterns.reverse(), col, options), match);
  assert.deepEqual(suggest(patterns, [[null,7,null]], options), ambiguous);
  assert.deepEqual(suggest(patterns, [[null,7,null,9]], scope), ambiguous);
});

test('either click order or postimage disagreement is sufficient for abstention', () => {
  const first = teach(), reversed = teach({clicks:[[0,0],[0,1]]});
  const other = teach({after:[[null,null,13]]});
  assert.deepEqual(suggest([first, reversed], [[null,0]], scope), ambiguous);
  assert.deepEqual(suggest([first, other], [[null,0]], scope), ambiguous);
});

test('a unique predicted effect cannot certify an unchanged prerequisite', () => {
  // The host allows moving a token only if there is another copy. The third
  // cell was neither clicked nor changed, so the proposed move lacks a guard.
  const live = [[null,7,8]];
  const proposal = suggest([teach()], live, scope);
  assert.equal(proposal.status, 'candidate');
  assert.deepEqual(proposal.after, [[7,null,8]]);
  assert.equal(live[0].filter(v => v === 7).length, 1);
  assert.equal('verified' in proposal, false);
});

test('refuses invalid evidence, unbound output tokens and malformed live data', () => {
  for (const change of [{verified:1}, {id:''}, {before:[[1],[2,3]]}, {after:[[1]]},
    {after:demo().before}, {after:[[14,null,13]]}, {clicks:[]}, {clicks:[[1,0]]},
    {clicks:[[0,0.5]]}, {clicks:[[0,0,0]]}]) {
    assert.throws(() => teach(change), TypeError);
  }
  const pattern = teach();
  for (const grid of [[], [[,1]], [[null,NaN]], [[false,1]], [[null,1],[2]]])
    assert.deepEqual(suggest([pattern], grid, scope), invalid);
  assert.deepEqual(suggest([pattern], [[null,1]], {...scope,rotations:1}), invalid);
  assert.deepEqual(suggest([], [[null,1]], scope), none);
});
