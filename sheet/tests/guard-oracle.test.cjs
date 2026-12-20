'use strict';

// Logic check only. The oracle enumerates conjunctions and runs each as a
// classifier. It never constructs an edge from a rejected example.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {infer,prepare} = require('../src/guard-memory.js');

const keys = ['copy', 'checked', 'locked'];
const holds = (rule, facts) => rule.every(({key, value}) => facts[key] === value);
const subset = (a, b) => a.every(literal => b.includes(literal));
const minimal = rules => rules.filter(r =>
  !rules.some(s => s.length < r.length && subset(s, r)));

function domain(fields) {
  let worlds = [{}], rules = [[]];
  for (const key of fields) {
    const literals = [false, true].map(value => ({key, value}));
    worlds = worlds.flatMap(x => literals.map(l => ({...x, [key]:l.value})));
    // Each field may be absent, required false, or required true. Reuse
    // literal references so subset checks are independent of serialization.
    rules = rules.flatMap(r => [r, ...literals.map(l => [...r, l])]);
  }
  return {worlds, rules:rules.filter(r => r.length)};
}

function vote(rules, facts) {
  const wins = rules.filter(r => holds(r, facts)).length;
  return wins === 0 ? 'veto' : wins === rules.length ? 'allow' : 'ask';
}

function oracle(fields, rules, examples) {
  const consistent = rules.filter(r =>
    examples.every(e => holds(r, e.facts) === e.allow));
  if (!consistent.length) return {stop:'conflict'};
  if (new Set(examples.map(e => e.allow)).size < 2) return {stop:'untrained'};
  const lean = minimal(consistent);
  const all = [...new Set(lean.flat())];
  const required = fields.flatMap(key => all.filter(l => l.key === key));
  const full = [...new Set(consistent.flat())];
  const common = fields.flatMap(key => full.filter(l => l.key === key));
  // Independently recover the irreducible veto sets. Try every subset of the
  // surviving literals as a set of violations and retain minimal blockers.
  let subsets = [[]];
  for (const literal of required)
    subsets = subsets.flatMap(s => [s, [...s,literal]]);
  const edges = minimal(subsets.filter(s =>
    lean.every(rule => rule.some(l => s.includes(l)))));
  return {consistent, lean, required, edges, common};
}

// Ignore ordering of edges but preserve literal order within each edge.
const edgeLabels = edges => edges.map(edge => edge.map(l =>
  JSON.stringify([l.key,l.value])).join('|')).sort();

test('all partial Boolean truth tables on one to three fields agree with direct signed conjunctions', () => {
  let tables = 0, queries = 0;
  for (let n = 1; n <= 3; ++n) {
    const fields = keys.slice(0,n);
    const {worlds, rules} = domain(fields);
    for (let code = 0; code < 3 ** worlds.length; ++code) {
      // Each fact row is unlabeled, vetoed or allowed, independently.
      ++tables;
      let digits = code;
      const examples = [];
      for (const facts of worlds) {
        const label = digits % 3;
        digits = Math.floor(digits / 3);
        if (label) examples.push({facts,allow:label===2});
      }
      const expected = oracle(fields,rules,examples);
      const decide = prepare(fields,examples);
      for (const facts of worlds) {
        ++queries;
        const actual = infer(fields,examples,facts);
        const where = 'fields=' + n + ' ternary table=' + code + ' query=' + JSON.stringify(facts);
        assert.deepEqual(decide(facts),actual,where);
        assert.equal(actual.status, expected.stop ?? vote(expected.lean,facts), where);
        assert.equal(actual.strict, expected.stop ?? vote(expected.consistent,facts), where);
        if (expected.stop) continue;
        if (actual.strict==='ask') {
          for (const [answer, rule] of Object.entries(actual.witnesses)) {
            assert.ok(rule.length && ['allow','veto'].includes(answer),where);
            assert.ok(examples.every(ex=>holds(rule,ex.facts)===ex.allow),where);
            assert.equal(holds(rule,facts),answer==='allow',where);
          }
          assert.equal(Object.keys(actual.witnesses).length,2);
        } else assert.equal(actual.witnesses,null);
        assert.deepEqual(actual.required,expected.required,where);
        assert.deepEqual(actual.common,expected.common,where);
        assert.deepEqual(edgeLabels(actual.edges),edgeLabels(expected.edges),where);
      }
    }
  }
  assert.equal(tables,6651);
  assert.equal(queries,52830);
});

const row = (copy,checked,locked) => ({copy,checked,locked});
const yes = (...values) => ({allow:true, facts:row(...values)});
const no = (...values) => ({allow:false, facts:row(...values)});

test('a longer inclusion-minimal explanation can overrule a shortest-only decision', () => {
  // Both "copy" and "checked AND not locked" explain these judgments.
  const examples = [yes(true,true,false), no(false,false,false), no(false,true,true)];
  const redundant = no(false,false,true);
  for (const facts of [row(true,false,false), row(false,true,false)]) {
    const result = infer(keys,examples,facts);
    assert.equal(result.status,'ask');
    assert.equal(result.strict,'ask');
    assert.deepEqual(result.required,[
      {key:'copy',value:true},{key:'checked',value:true},{key:'locked',value:false}
    ]);
    const again = infer(keys,[redundant,...examples.slice().reverse(),examples[0],redundant],facts);
    assert.equal(again.status,result.status);
    assert.equal(again.strict,result.strict);
    assert.deepEqual(again.required,result.required);
    assert.deepEqual(edgeLabels(again.edges),edgeLabels(result.edges));
  }
});

test('minimal consensus and strict consensus diverge on an untouched condition', () => {
  const examples = [yes(true,true,false), no(false,true,false), no(false,false,true)];
  const result = infer(keys,examples,row(true,false,true));
  assert.equal(result.status,'allow');
  assert.equal(result.strict,'ask');
  assert.deepEqual(result.required,[{key:'copy',value:true}]);
  assert.deepEqual(result.edges,[[{key:'copy',value:true}]]);
});

test('contradictions take priority even when there is only one class of evidence', () => {
  const a = {facts:{copy:true},allow:true};
  const b = {facts:{copy:false},allow:true};
  for (const examples of [[a,b], [a,b].map(e=>({...e,allow:false})), [a,{...a,allow:false}]]) {
    const result = infer(['copy'],examples,{copy:true});
    assert.equal(result.status,'conflict');
    assert.equal(result.strict,'conflict');
  }
});

test('a three-field table embedded at the boundaries of 32 bits has the same explanations', () => {
  const fields = [keys[0],...Array.from({length:29},(_,i)=>'pad'+i),...keys.slice(1)];
  const extend = (facts,fill) => ({...Object.fromEntries(fields.map(k=>[k,fill])),...facts});
  // Both signs occur for each filler among the accepted labels.
  const examples = [yes(true,true,false),no(false,false,false),no(false,true,true)];
  const padded = examples.flatMap(e => [true,false].map(fill =>
    ({facts:extend(e.facts,fill),allow:e.allow})));
  const {worlds,rules} = domain(keys);
  const expected = oracle(keys,rules,examples);
  const decide = prepare(fields,padded);
  for (const facts of worlds) {
    const result = decide(extend(facts,true));
    assert.equal(result.status,vote(expected.lean,facts));
    assert.equal(result.strict,vote(expected.consistent,facts));
    assert.deepEqual(result.required,expected.required);
    assert.deepEqual(result.common,expected.common);
    assert.deepEqual(edgeLabels(result.edges),edgeLabels(expected.edges));
  }
});
