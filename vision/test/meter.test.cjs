'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createMeter}=require('../vision-timing.cjs');

// Exact quarter-millisecond ticks exercise fractional values without
// floating-point tolerances. No sleeps, system clock or external calls.
function clock(){
  let now=1000.25;
  const meter=createMeter(()=>now);
  const advance=ms=>{now+=ms;};
  return {meter,advance,begin:()=>meter.begin(now),
    phase:(key,ms)=>meter.phase(key,()=>advance(ms))};
}
function deferred(){
  let resolve;
  const promise=new Promise(done=>{resolve=done;});
  return {promise,resolve};
}
const selected=(route,elapsedMs)=>({route,elapsedMs,status:'selected',attempted:true,pendingHost:false});

test('an injected clock reconciles every phase, dispatch offset, idle gap and setup separately',async()=>{
  const {meter,advance,begin,phase}=clock();
  advance(3.25);
  const {timing}=meter.expose({});
  advance(70);
  begin();
  advance(1);
  await phase('captureMs',2);
  await phase('decisionMs',7.5);
  advance(3);
  await phase('actMs',4.25);
  await phase('reviewMs',8.5);
  await phase('outcomeMs',1.25);
  await phase('receiptMs',3.5);
  advance(1.5);
  const a=selected('agent',32.5);
  assert.deepEqual(meter.finish(a).timing,{...a,captureMs:2,decisionMs:7.5,dispatchMs:13.5,
    actMs:4.25,reviewMs:8.5,localCheckMs:0,outcomeMs:1.25,receiptMs:3.5,otherMs:5.5,
    decisions:1,reviews:1,localChecks:0,outcomeChecks:1});

  advance(200);
  begin();
  advance(0.75);
  await phase('captureMs',0.5);
  await phase('actMs',1.75);
  await phase('localCheckMs',2.25);
  await phase('outcomeMs',0.75);
  await phase('receiptMs',1);
  advance(0.5);
  const b=selected('local',7.5);
  assert.deepEqual(meter.finish(b).timing,{...b,captureMs:0.5,decisionMs:0,dispatchMs:1.25,
    actMs:1.75,reviewMs:0,localCheckMs:2.25,outcomeMs:0.75,receiptMs:1,otherMs:1.25,
    decisions:0,reviews:0,localChecks:1,outcomeChecks:1});
  assert.deepEqual(timing(),{captureMs:2.5,decisionMs:7.5,actMs:6,reviewMs:8.5,
    localCheckMs:2.25,outcomeMs:2,receiptMs:4.5,otherMs:6.75,decisions:1,reviews:1,
    localChecks:1,outcomeChecks:2,setupMs:3.25,closeMs:0,activeMs:40,turns:2,
    selected:2,localCompleted:1,attempts:2,unsettled:0});
});

test('cut off a pending action at the supplied deadline even if finish runs later',async()=>{
  const {meter,advance,begin,phase}=clock(),previous=deferred(),next=deferred();
  const {timing}=meter.expose({});
  begin();
  await phase('captureMs',2);
  advance(1);
  const oldAction=meter.phase('actMs',()=>previous.promise);
  advance(20);
  const result={route:'local',status:'inspect',attempted:true,pendingHost:true,elapsedMs:9.5};
  const first=meter.finish(result).timing;
  assert.deepEqual(first,{...result,captureMs:2,decisionMs:0,dispatchMs:3,actMs:6.5,reviewMs:0,
    localCheckMs:0,outcomeMs:0,receiptMs:0,otherMs:1,decisions:0,reviews:0,localChecks:0,outcomeChecks:0});
  const snapshot=structuredClone([first,timing()]);

  // The clock owns no input capability. Adversarially settle an old
  // promise while the next timer is running, independently of host locks.
  advance(50);
  begin();
  await phase('captureMs',1);
  const decision=meter.phase('decisionMs',()=>next.promise);
  advance(2);
  previous.resolve();
  await oldAction;
  assert.deepEqual([first,timing()],snapshot);
  await assert.rejects(meter.phase('actMs',assert.fail),/invalid-phase/);
  advance(4);
  next.resolve();
  await decision;
  const second=meter.finish({route:'agent',status:'stopped',attempted:false,pendingHost:false,elapsedMs:7}).timing;
  assert.deepEqual([second.dispatchMs,second.decisionMs,second.actMs,second.otherMs],[null,6,0,0]);
  const t=timing();
  assert.deepEqual([t.turns,t.selected,t.attempts,t.unsettled,t.activeMs,t.actMs,t.decisionMs],
    [2,0,1,1,16.5,6.5,6]);
});

test('a rejected phase counts once and cannot leave the meter open or start overlapping work',async()=>{
  const {meter,begin,advance}=clock();
  const {timing}=meter.expose({});
  await assert.rejects(meter.phase('decisionMs',assert.fail),/invalid-phase/);
  begin();
  assert.throws(begin,/overlapping-turn/);
  await assert.rejects(meter.phase('unknownMs',assert.fail),/invalid-phase/);
  await assert.rejects(meter.phase('decisionMs',()=>{advance(3.75);throw Error('refused');}),/refused/);
  const r=meter.finish({route:'agent',status:'handoff',pendingHost:false,attempted:false,elapsedMs:3.75});
  assert.deepEqual([r.timing.decisionMs,r.timing.otherMs,timing().decisions,timing().selected],[3.75,0,1,0]);
  begin();
  assert.equal(meter.finish({route:'none',status:'handoff',pendingHost:false,attempted:false,elapsedMs:0}).timing.decisionMs,0);
});

test('bill only the first successful close or abort, never rebill teardown or fold it into active time',()=>{
  for(const first of ['close','abort']){
    const {meter,advance}=clock();
    let busy=true;
    advance(2.5);
    const d=meter.expose({close(){
      if(busy)throw Error('busy');
      advance(4.5);
    },abort(){advance(7.25);}});
    assert.throws(d.close,/busy/);
    assert.equal(d.timing().closeMs,0);
    busy=false;
    d[first]();
    const snapshot=d.timing();
    assert.deepEqual([snapshot.setupMs,snapshot.closeMs,snapshot.activeMs,snapshot.turns],
      [2.5,first==='close'?4.5:7.25,0,0]);
    advance(50);
    d.close();
    d.abort();
    assert.deepEqual(d.timing(),snapshot);
  }
});
