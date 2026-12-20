'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {create}=require('../src/guarded-episode.js');
const {compile}=require('../src/episode-pattern.js');
const {prepare,infer}=require('../src/guard-memory.js');
const keys=['copy','checked'];
const example=(copy,checked,allow)=>({facts:{copy,checked},allow});
const labels=[example(true,true,true),example(false,false,false),example(false,true,false)];
const scope='organize-preview';
const p=compile({before:[[null,1,1]],after:[[1,null,1]],clicks:[[0,1],[0,0]],id:'a',verified:true},{scope});
function host(opts={}) {
  return create({bank:[p],scope,keys,examples:labels,...opts});
}
function view(copy=true,checked=true) {
  return {scope,revision:1,grid:[[null,7,copy?7:9]],facts:{copy,checked}};
}
test('unique local shape still needs the unchanged fact and strict agreement',()=>{
  const h=host();
  assert.deepEqual(h.offer(view(false,true)),{status:'hold',reason:'veto'});
  const v=view(true,false);
  assert.equal(infer(keys,labels,v.facts).status,'allow');
  assert.deepEqual(h.offer(v),{status:'hold',reason:'ask'});
  h.replace([...labels,example(true,false,true)]);
  const {ticket}=h.offer(v);
  const result=h.take(ticket,v);
  assert.equal(result.status,'candidate');
  assert.deepEqual(result.after,[[7,null,7]]);
  assert.deepEqual(result.clicks,[[0,1],[0,0]]);
  assert.equal(h.take(ticket,v).reason,'stale');
});
test('recheck goal, scene, evidence, current action ambiguity and revision before handoff',()=>{
  const h=host();
  for (const [edit,reason] of [
    [v=>v.scope='another','scope'],[v=>v.revision++,'stale'],[v=>v.grid[0][2]=5,'stale'],
    [v=>v.grid[0][0]=1,'none'],[v=>v.grid.push([null,7,7]),'ambiguous'],
    [v=>v.facts.copy=false,'veto'],[v=>delete v.facts.checked,'invalid'],
    [v=>Object.defineProperty(v,'grid',{get:()=>{throw Error('untrusted')}}),'invalid']
  ]){
    const v=view(), {ticket}=h.offer(v);
    edit(v);
    assert.equal(h.take(ticket,v).reason,reason);
    assert.equal(h.take(ticket,view()).reason,'stale');
  }
  const {ticket}=h.offer(view());
  h.replace(labels);
  assert.equal(h.take(ticket,view()).reason,'stale');
  const one=h.offer(view()),two=h.offer(view());
  assert.equal(h.take(one.ticket,view()).reason,'stale');
  assert.equal(h.take(two.ticket,view()).status,'candidate');
  const last=h.offer(view());
  h.cancel();
  assert.equal(h.take(last.ticket,view()).reason,'stale');
});
test('clock rollback, exact deadline and changes to an irrelevant fact invalidate a pending ticket',()=>{
  let now=10;
  const h=host({now:()=>now,ttlMs:20,examples:[...labels,example(true,false,true)]});
  for (const t of [9,30,Infinity,NaN]){
    now=10;
    const {ticket}=h.offer(view());
    now=t;
    assert.equal(h.take(ticket,view()).reason,'expired');
  }
  now=20;
  const {ticket}=h.offer(view());
  assert.equal(h.take(ticket,view(true,false)).reason,'stale');
});
test('32-bit high bit, data copies and malformed records',()=>{
  const names=Array.from({length:32},(_,i)=>'p'+i);
  const yes=Object.fromEntries(names.map(k=>[k,false]));
  const no={...yes,p31:true};
  const pred=prepare(names,[{facts:yes,allow:true},{facts:no,allow:false}]);
  assert.equal(pred(no).strict,'veto');
  assert.deepEqual(pred(yes).required,[{key:'p31',value:false}]);
  no.p31=false;
  names[31]='replaced';
  assert.equal(pred(no).strict,'allow');
  assert.equal(pred({...no,bogus:true}).strict,'invalid');
  for (const bad of [null,{},[],{...no,p9:1},Object.create(no),{...no,get p1(){throw Error('no')}}])
    assert.equal(pred(bad).strict,'invalid');
  assert.equal(infer(['copy','copy'],[],{}).strict,'invalid');
  assert.equal(infer(keys,[...labels,{}],view().facts).strict,'invalid');
});
