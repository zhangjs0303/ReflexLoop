'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createVariantMemory}=require('../variant-memory.cjs');
const empty={entries:0,conflicts:0,active:0};
function step(m,key,label,mode,allow=true){
  const p=m.plan(key,allow);
  assert.ok(Object.isFrozen(p));
  assert.equal(p.mode,mode);
  assert.deepEqual(Object.keys(p),['mode','prediction']);
  if(['learn','conflict','capacity'].includes(mode))assert.equal(p.prediction,null);
  else assert.equal(typeof p.prediction,'string');
  const result=m.record(p,label,mode==='local'?'local':'agent');
  assert.ok(Object.isFrozen(result));
  return result;
}
function ready(m,key,label){
  assert.deepEqual(step(m,key,label,'learn',false),
    {shadowAccepted:false,counterexample:false,ready:false});
  for(const last of [false,true]){
    assert.deepEqual(step(m,key,label,'shadow',false),
      {shadowAccepted:true,counterexample:false,ready:last});
  }
}

test('two shadow matches apply to the same key only and local uses never earn shadow credit',()=>{
  const m=createVariantMemory();
  const key='__proto__',text='Paper A';
  ready(m,key,text);
  step(m,'second','Other','learn');
  for(let i=0;i<7;i++){
    assert.deepEqual(step(m,key,text,'local'),{shadowAccepted:false,counterexample:false,ready:true});
    if(!i)step(m,'second','Other','shadow');
  }
  assert.deepEqual(m.counts(),{entries:2,conflicts:0,active:1});
  assert.ok(Object.isFrozen(m.counts()));
  assert.deepEqual(step(m,key,text,'audit'),{shadowAccepted:false,counterexample:false,ready:true});
  step(m,key,text,'local');
  step(m,'second','Other','shadow');
  step(m,'second','Other','local');
  assert.equal(m.counts().active,2);
});

test('non-default bounds, mandatory audit, and a fresh verified observation restart the interval',()=>{
  const m=createVariantMemory({shadowMatches:3,auditEvery:2});
  step(m,'x','Y','learn');
  for(const done of [false,false,true])assert.equal(step(m,'x','Y','shadow').ready,done);
  for(const mode of ['local','observe','local','audit','local']){
    assert.equal(step(m,'x','Y',mode,mode!=='observe').ready,true);
  }
});

test('an exact teacher disagreement in every prediction phase retires only the affected key',()=>{
  for(const phase of ['shadow','observe','audit']){
    const m=createVariantMemory({auditEvery:2});
    ready(m,'B','Other');
    if(phase==='shadow')step(m,'A','é','learn');
    else ready(m,'A','é');
    if(phase==='audit')step(m,'A','é','local');
    const ticket=m.plan('A',phase!=='observe');
    assert.deepEqual(ticket,{mode:phase,prediction:'é'});
    assert.deepEqual(m.record(ticket,'e\u0301','agent'),
      {shadowAccepted:false,counterexample:true,ready:false});
    for(let i=0;i<8;i++)assert.deepEqual(step(m,'A','é','conflict'),
      {shadowAccepted:false,counterexample:false,ready:false});
    step(m,'B','Other','local');
    assert.deepEqual(m.counts(),{entries:2,conflicts:1,active:1});
    m.reset();
    assert.deepEqual(m.counts(),empty);
    ready(m,'A','é');
  }
});

test('capacity blocks new learning without evicting either a conflict or a live memory',()=>{
  const m=createVariantMemory();
  ready(m,'0','Left');
  step(m,'1','Left','learn');
  step(m,'1','Right','shadow');
  for(let i=2;i<64;i++)step(m,String(i),'Right','learn');
  for(let i=0;i<99;i++)assert.equal(step(m,'new','Right','capacity').ready,false);
  step(m,'0','Left','local');
  step(m,'1','Right','conflict');
  assert.deepEqual(m.counts(),{entries:64,conflicts:1,active:1});
});

test('only the live object may complete, once, on the memory that issued it',()=>{
  const m=createVariantMemory(),other=createVariantMemory();
  const expired=m.plan('X',true);
  assert.throws(()=>m.plan('X',false),/variant-pending/);
  assert.deepEqual(m.counts(),empty);
  m.reset();
  const p=m.plan('X',true);
  const foreign=other.plan('X',true);
  for(const q of [undefined,null,expired,foreign,{...p},new Proxy(p,{})])
    assert.throws(()=>m.record(q,'X','agent'),/stale-variant-plan/);
  assert.equal(m.record(p,'x','agent').ready,false);
  assert.throws(()=>m.record(p,'x','agent'),/stale-variant-plan/);
  const shadow=m.plan('X',true);
  assert.throws(()=>m.record(p,'x','agent'),/stale-variant-plan/);
  assert.equal(m.record(shadow,'x','agent').shadowAccepted,true);
});

test('bad live completions never teach or get a second attempt',()=>{
  for(const label of [null,false,{},['X'],'',' ','a\nb','a\u200db','a\udfff','X'.repeat(257)]){
    const m=createVariantMemory(),p=m.plan('X',false);
    assert.throws(()=>m.record(p,label,'agent'),/invalid-variant-receipt/);
    assert.throws(()=>m.record(p,'Good','agent'),/stale-variant-plan/);
    assert.deepEqual(m.counts(),empty);
    assert.throws(()=>m.plan('X',true),/variant-needs-reset/);
    m.reset();step(m,'X','Good','learn');
  }
  for(const [warm,route,label] of [[true,'agent','X'],[true,'local','x'],[false,'local','X'],[false,'direct','X']]){
    const m=createVariantMemory();
    if(warm)ready(m,'key','X');
    const p=m.plan('key',true);
    assert.throws(()=>m.record(p,label,route),/invalid-variant-receipt/);
    assert.throws(()=>m.plan('key',true),/variant-needs-reset/);
  }
});

test('reject invalid limits and requests without executing accessors or coercions',()=>{
  let ran=false;
  const fake={get shadowMatches(){ran=true;return 2;}};
  const proxy=new Proxy({},{getPrototypeOf(){ran=true;return Object.prototype;}});
  const hostile={toString(){ran=true;return 'x';}};
  assert.deepEqual(createVariantMemory({}).counts(),empty);
  for(const bad of [fake,proxy,null,[1],Object.create(null),{extra:1},{[Symbol('s')]:0},
    {shadowMatches:1},{shadowMatches:17},{auditEvery:1},{auditEvery:65},{auditEvery:2.5},{auditEvery:'2'}]){
    assert.throws(()=>createVariantMemory(bad),/invalid-variant-options/);
  }
  const m=createVariantMemory({shadowMatches:16,auditEvery:64});
  for(const [k,b] of [['',true],[null,false],[hostile,true],['valid',1],['valid',undefined]])
    assert.throws(()=>m.plan(k,b),/invalid-variant-request/);
  assert.deepEqual(m.counts(),empty);
  assert.equal(ran,false);
});
