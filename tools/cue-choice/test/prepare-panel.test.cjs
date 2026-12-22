'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {setup,edit,trace}=require('./transfer-fixture.cjs');
const {createSwitchPilot}=require('../switch-pilot.cjs');
const {setTimeout:pause}=require('node:timers/promises');

function fixture(t){
  const x=setup(t,{build(opts,s){
    s.visit=1;
    delete opts.surfaceKey;
    return createSwitchPilot({...opts,watchVisit:()=>s.visit});
  }});
  const go=i=>{x.s.visit++;x.show(i);};
  return {...x,go};
}
test('prepare does not accept a goal, train, inspect a value or dispatch',async t=>{
  const {pilot,s,teach,run,go}=fixture(t);
  assert.throws(()=>pilot.prepare({text:'SOLO'}));
  assert.throws(()=>pilot.prepare({on:true}));
  assert.throws(()=>pilot.prepare({maxAgeMs:12000}));
  assert.equal((await pilot.prepare()).reason,'preparation-unavailable');
  assert.equal(s.captures,0);
  await teach();
  assert.equal((await pilot.prepare()).reason,'preparation-unavailable');
  go(3);
  const totals=pilot.counts(),grants=s.grants;
  const ready=await pilot.prepare();
  assert.equal(ready.status,'prepared',JSON.stringify(ready));
  assert.equal(ready.dispatched,false);assert.equal(ready.attempted,false);
  assert.deepEqual(pilot.counts(),totals);
  assert.deepEqual([s.scans,s.reads,s.clicks.length,s.grants],[2,6,3,grants]);
  assert.equal((await pilot.prepare()).reason,'preparation-unavailable');
  const r=await run(3);
  assert.equal(r.status,'changed',JSON.stringify(r));
  assert.equal(r.watch.mode,'prepared');
  assert.ok(r.preparation.samples>=4&&r.preparation.elapsedMs>0);
  assert.deepEqual([s.scans,s.reads,s.clicks.length,s.grants],[2,6,4,grants+2]);
  assert.equal(pilot.counts().reader.layouts,2);
  const next=await run(4);
  assert.equal(next.watch.mode,'receipt');assert.equal(next.preparation,undefined);
  assert.equal(next.status,trace.steps[4].status);
});
for(const [name,change] of [
  ['one pixel',s=>s.png=edit(s.png,14,34)],
  ['revision',s=>s.epoch++],
  ['visit',s=>s.visit++],
  ['owner',s=>s.account='another'],
  ['withdrawn grant',s=>s.onGrant=g=>g.allowed=false],
  ['second grant',s=>{let n=0;s.onGrant=g=>{if(++n===2)g.allowed=false;};}],
  ['expiry',()=>pause(30)]
])test('prepared view vetoes '+name,async t=>{
  const {s,go,pilot,teach,run}=fixture(t);await teach();go(3);
  const prime=await pilot.prepare({maxAgeMs:name==='expiry'?10:3000});
  assert.equal(prime.status,'prepared');
  await change(s);
  const result=await run(3);
  assert.equal(result.status,'handoff',JSON.stringify(result));
  assert.equal(result.dispatched,false);assert.equal(s.clicks.length,3);assert.equal(s.reads,6);
  assert.equal(pilot.counts().stage,'cold');
});
test('a change during recognition prevents preparation itself',async t=>{
  const {s,go,pilot,teach}=fixture(t);await teach();go(3);
  s.onScan=()=>{s.png=edit(s.png,14,34);s.epoch++;};
  const r=await pilot.prepare();
  assert.equal(r.status,'handoff');assert.equal(r.dispatched,false);
  assert.equal(s.clicks.length,3);
});
test('preparation never bypasses an explicit teacher request',async t=>{
  const {s,go,pilot,teach,run}=fixture(t);await teach();go(3);
  await pilot.prepare();
  const r=await run(3,{transferMode:'teacher'});
  assert.equal(r.watch.mode,'prepared');assert.equal(r.route,'agent');
  assert.equal(r.status,'changed');assert.equal(s.reads,8);
});
test('overlapping requests and cancellation cannot spend a pending preparation',async t=>{
  const {s,go,pilot,teach,run}=fixture(t);await teach();go(3);
  const abort=new AbortController();
  const pending=pilot.prepare({signal:abort.signal});
  await assert.rejects(run(3),/already-running/);
  abort.abort();
  const r=await pending;
  assert.ok(['handoff','inspect'].includes(r.status));
  assert.equal(s.reads,6);assert.equal(s.clicks.length,3);
  await pause(50);
});
test('one isolated raster per pinned frame, closed scope never answers from cache',()=>{
  const {frameScope,readRaster}=require('../frame-scope.cjs');
  const {image}=require('./transfer-fixture.cjs');
  const scope=frameScope(),other=frameScope();
  const raw=image(0),a=scope.clean(raw),b=other.clean(raw);
  const mutable=readRaster(a.clean);
  mutable.pixels.fill(0);
  assert.ok(readRaster(a.clean).pixels.some(v=>v>0));
  a.clean[33]^=1;
  assert.throws(()=>readRaster(a.clean),/invalid-switch-capture/);
  a.clean[33]^=1;
  assert.deepEqual(scope.close(),{pinned:1,reused:2});
  assert.deepEqual(readRaster(a.clean),readRaster(b.clean));
  assert.deepEqual(other.close(),{pinned:1,reused:1});
  assert.throws(()=>scope.clean(raw));
});
