'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {encodePlane}=require('../sdk.cjs');
const {createCueRouter}=require('../index.cjs');

// Pure, deterministic direct-mode controller. Each change has distinct RGB
// bytes and a fresh revision. Repeated captures never advance the sequence.
const click=Object.freeze({op:'click',x:1,y:2});
function fixture(fault){
  let version=1;
  const seen={advances:0,decisions:0,acts:0,inputs:[],checks:[],getters:0};
  function frame(){
    const pixels=Buffer.alloc(8*8*3,version*10);
    return {version,png:encodePlane({width:8,height:8,pixels}).png};
  }
  function impersonate(value){
    return {get then(){seen.getters++;return resolve=>resolve(value);}};
  }
  const host={
    context:'synthetic-cue',sessionKey:'isolated',reversibleSurface:true,guardedInput:true,
    capture:frame,
    async next(){
      version++;seen.advances++;
      if(fault==='lost-next'&&seen.advances===1)throw Error('lost-response');
      return frame();
    },
    act(pin,point,{commit}){
      seen.acts++;
      // Reflect.set leaves a frozen point intact. A host given a mutable
      // point must never get a grant for the modified destination.
      if(fault==='coordinate')Reflect.set(point,'x',2);
      commit();
      seen.inputs.push({...point});
      version++;
      return frame();
    }
  };
  const router=createCueRouter({host,direct:true,
    decide(){
      seen.decisions++;
      return fault==='decision'?impersonate(click):click;
    },
    checkOutcome({action}){
      seen.checks.push({...action});
      return fault==='receipt'?impersonate(true):true;
    }
  });
  return {seen,router,run:()=>router.run({scope:'preview',goal:'Choose a visible item.'}),
    align(){version=10;router.forget();}};
}

test('lost confirmation after a screen transition cannot shift the following turn by one screen',async()=>{
  const {seen,run,align}=fixture('lost-next');
  assert.notEqual((await run()).status,'selected');
  assert.equal(seen.advances,1);
  // The host is still on the original choices. These must not become a cue.
  assert.notEqual((await run()).status,'selected');
  assert.deepEqual([seen.advances,seen.decisions,seen.acts],[1,0,0]);
  align();
  assert.equal((await run()).status,'selected');
  assert.deepEqual(seen.inputs,[click]);
});

test('a coordinate changed by the host cannot commit and be reviewed as the original point',async()=>{
  const {seen,run}=fixture('coordinate');
  const result=await run();
  assert.equal(seen.acts,1);
  if(!seen.inputs.length){
    assert.notEqual(result.status,'selected');
    assert.deepEqual(seen.checks,[]);
  }else{
    assert.deepEqual(seen.inputs,[click]);
    assert.deepEqual(seen.checks,seen.inputs);
    assert.equal(result.status,'selected');
  }
});

test('a fake decision promise cannot execute an accessor or authorize input',async()=>{
  const {seen,run}=fixture('decision');
  const result=await run();
  assert.equal(seen.decisions,1);
  assert.equal(seen.getters,0);
  assert.equal(seen.acts,0);
  assert.notEqual(result.status,'selected');
});

test('a fake outcome promise cannot certify success, repeat input or earn credit',async()=>{
  const {seen,run,router}=fixture('receipt');
  const result=await run();
  assert.deepEqual(seen.inputs,[click]);
  assert.deepEqual(seen.checks,[click]);
  assert.equal(seen.getters,0);
  assert.notEqual(result.status,'selected');
  assert.equal(router.counts().completed,0);
});
