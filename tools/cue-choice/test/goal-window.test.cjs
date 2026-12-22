'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {setup,edit,trace}=require('./transfer-fixture.cjs');
const {createSwitchPilot}=require('../switch-pilot.cjs');
function deferred(){
  let resolve;
  const promise=new Promise(r=>resolve=r);
  return {promise,resolve};
}
async function start(t){
  const x=setup(t,{build(options,s){
    delete options.surfaceKey;
    s.visit=1;s.task=1;
    return createSwitchPilot({...options,watchVisit:()=>s.visit});
  }});
  await x.teach();
  x.s.visit++;x.show(3);
  const planned=(decide,opts={})=>x.pilot.runPlanned({decide,revision:()=>x.s.task,
    timeoutMs:5000,allowLocal:true,...opts});
  return {...x,planned};
}
const goal={text:trace.steps[3].text,on:trace.steps[3].on};
test('planner can stay pending through localization, without a grant or input',async t=>{
  const {planned,s,run,pilot}=await start(t);
  const found=deferred(),answer=deferred();
  const grants=s.grants;
  s.onScan=()=>found.resolve();
  const ready=planned(args=>{
    assert.deepEqual(Object.keys(args),['signal']);
    return answer.promise;
  });
  await found.promise;
  assert.equal(s.clicks.length,3);assert.equal(s.reads,6);assert.equal(s.grants,grants);
  await assert.rejects(run(3),/already-running/);
  assert.throws(()=>pilot.forget(),/already-running/);
  answer.resolve(goal);
  const r=await ready;
  assert.equal(r.status,'changed',JSON.stringify(r));
  assert.equal(s.grants,grants+2);
  const a=r.timing;
  assert.equal(a.delivered,true);assert.equal(a.scanFinished,true);
  assert.ok(a.overlapMs>0&&a.overlapMs<=a.plannerEndMs-a.plannerStartMs);
  assert.ok(r.dispatch.committedMs>=Math.max(a.plannerEndMs,a.scanEndMs));
  assert.ok(r.elapsedMs>=r.dispatch.committedMs);
});
test('serial mode waits for a decision before reading any frame',async t=>{
  const {planned,s}=await start(t);
  const count=s.captures;
  const r=await planned(async()=>{assert.equal(s.captures,count);return goal;},{overlap:false});
  assert.equal(r.status,'changed');assert.equal(r.timing.overlapMs,0);
  assert.ok(r.timing.plannerEndMs<=r.timing.scanStartMs);
});
for(const [when,mutate,reason] of [
  ['goal revised on the same raster',s=>s.task++,'goal-version-changed'],
  ['same visit, different raster',s=>s.png=edit(s.png,14,34),'switch-frame-changed'],
  ['change of owner',s=>s.account='someone-else','switch-session-changed'],
  ['new visit',s=>s.visit++,'watch-visit-changed']
])test('veto on '+when,async t=>{
  const {s,planned}=await start(t);
  const found=deferred(),answer=deferred();
  s.onScan=()=>found.resolve();
  const result=planned(()=>answer.promise);
  await found.promise;mutate(s);answer.resolve(goal);
  const r=await result;
  assert.equal(r.status,'handoff',JSON.stringify(r));assert.equal(r.reason,reason);
  assert.equal(s.clicks.length,3);assert.equal(s.reads,6);
});
test('goal changes on second grant cannot reach a mouse event',async t=>{
  const {s,planned}=await start(t);
  let n=0;s.onGrant=()=>{if(++n===2)s.task++;};
  const r=await planned(()=>goal);
  assert.equal(r.reason,'goal-version-changed');
  assert.equal(r.dispatched,false);assert.equal(s.clicks.length,3);
});
test('revision after input is reported as inspect and never retried',async t=>{
  const {s,planned}=await start(t);
  s.after=()=>s.task++;
  const r=await planned(()=>goal);
  assert.equal(r.status,'inspect');assert.equal(r.dispatched,true);
  let calls=0;
  const next=await planned(()=>{calls++;return goal;});
  assert.equal(next.status,'inspect');assert.equal(calls,0);assert.equal(s.clicks.length,4);
});
test('a failed observation cancels the pending decision and ignores late resolution',async t=>{
  const {s,planned}=await start(t);
  const answer=deferred();
  let signal;
  s.onScan=labels=>labels.pop();
  const r=await planned(o=>{signal=o.signal;return answer.promise;});
  assert.equal(r.status,'handoff');assert.ok(signal.aborted);
  assert.equal(r.timing.plannerSettled,false);
  answer.resolve(goal);
  await new Promise(r=>setImmediate(r));
  assert.equal(s.clicks.length,3);
});
test('an untrusted result cannot inject control options or trigger a getter',async t=>{
  const {planned,s}=await start(t);
  let read=false;
  const r=await planned(()=>({get text(){read=true;return goal.text;},on:true}));
  assert.equal(read,false);assert.equal(r.reason,'goal-declined');assert.equal(s.clicks.length,3);
});
test('planning time counts against the dispatch deadline',async t=>{
  const {planned,s}=await start(t);
  const answer=deferred();
  const r=await planned(()=>answer.promise,{dispatchWithinMs:100});
  assert.equal(r.reason,'dispatch-expired');assert.equal(r.dispatched,false);
  answer.resolve(goal);
  await new Promise(r=>setTimeout(r,50));
  assert.equal(s.clicks.length,3);
});
test('intent is pinned at entry even if the caller changes it before the first microtask',async t=>{
  const {s,planned}=await start(t);
  let called=0;
  const count=s.captures;
  const pending=planned(()=>{called++;return goal;});
  s.task++;
  const r=await pending;
  assert.equal(r.reason,'goal-version-changed');
  assert.equal(s.captures,count);assert.equal(called,0);assert.equal(s.clicks.length,3);
});
