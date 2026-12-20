'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createSkillRun}=require('../src/skill-run.cjs');
const {find}=require('../examples/visual-transfer/vision.cjs');
const hit=(view,key)=>view.labels.includes(key)?key:null;

test('a second skill can cover what the first misses, without trying the third',()=>{
  // A B A / C A D / E F G. The only repeated token is A.
  // B2 -> A2 completes the top row by filling its middle.
  const board={colors:[1,2,1,3,1,4,5,6,7],geometry:{n:3}};
  const end={d:[-1,0],p:[0,-1],q:[0,-2]};
  const middle={d:[1,0],p:[0,-1],q:[0,1]};
  assert.equal(find(board,[end]),null);
  const seen=[];
  const run=createSkillRun({allowModel:true,match:(o,s)=>{
    seen.push(s);return find(o,[s])?.action??null;
  }});
  const c=run.next(board,[end,middle,{}]);
  assert.deepEqual(c,{source:'local',checked:2,hit:2,action:[2,2,1,2]});
  assert.deepEqual(seen,[end,middle]);
});

test('all ten-step hit/miss sequences consult on the first miss at most once',()=>{
  for(const allowModel of [true,false])for(let bits=0;bits<1024;bits++){
    const run=createSkillRun({allowModel,match:hit});
    let consulted=false;
    for(let j=0;j<10;j++){
      const found=!!(bits&(1<<j)),o={labels:found?['blue']:[]};
      const k=run.next(o,['green','blue']);
      assert.equal(k.source,found?'local':allowModel&&!consulted?'model':'miss');
      assert.equal(k.checked,2);
      if(k.source==='miss')break;
      if(!found)consulted=true;
      assert.equal(run.acknowledge(k,true),j<9);
    }
    assert.throws(()=>run.next({labels:['blue']},['blue']));
  }
});

test('failed, stale, out of order or malformed responses cannot launch a second action',()=>{
  const run=createSkillRun({allowModel:true,match:hit}),o={labels:[]};
  const k=run.next(o,[]);
  assert.equal(k.source,'model');assert(Object.isFrozen(k));
  assert.throws(()=>run.next({},[]));
  assert.throws(()=>run.acknowledge({...k},true));
  assert(run.acknowledge(k,true));
  assert.throws(()=>run.acknowledge(k,true));
  assert.throws(()=>run.next(o,[]));
  const local=run.next({labels:['blue']},['blue']);
  assert.equal(run.acknowledge(local,1),false);
  assert.throws(()=>run.next({},[]));
  for(const match of [()=>undefined,()=>Promise.resolve(null),()=>{throw Error()}]){
    const bad=createSkillRun({allowModel:true,match});
    assert.throws(()=>bad.next({},[1]));
    assert.throws(()=>bad.next({},[]));
  }
  for(const limit of [0,11,1.5])assert.throws(()=>createSkillRun({match:hit,limit}));
});
