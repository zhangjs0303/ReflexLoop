'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createSwitchPilot}=require('../switch-pilot.cjs');
const {setup,edit}=require('./transfer-fixture.cjs');

async function away(t){
  let lease,controller,previous;
  const x=setup(t,{build(opts,s){
    delete opts.surfaceKey;s.visit=0;
    return createSwitchPilot({...opts,watchVisit:()=>s.visit,returnLease:()=>lease});
  }});
  const {s,show,teach,run}=x;
  const start=()=>{
    controller=new AbortController();
    lease={visit:++s.visit,signal:controller.signal};
  };
  const initial=s.png;
  await teach();
  const home=s.png;
  start();previous=lease.signal;show(3);
  const fresh=await run(3);
  assert.equal(fresh.watch.mode,'observe');
  assert.ok(fresh.watch.samples>=4&&fresh.watch.spanMs>=300);
  assert.equal(fresh.status,'changed');
  start();show(8);s.png=home;
  return {...x,initial,home,previous,controller,set:v=>{lease=v;}};
}
test('a protected return uses the last full postcondition and a new goal, including a no-op',async t=>{
  const {s,request}=await away(t);
  const n=s.grants,reads=s.reads,scans=s.scans;
  const r=await request('LEAD',true);
  assert.equal(r.status,'already',JSON.stringify(r));
  assert.equal(r.watch.mode,'locked-return');assert.equal(r.watch.samples,2);
  assert.equal(r.watch.id,1);assert.equal(s.grants,n+2);assert.equal(s.clicks.length,4);
  const next=await request('WAVE',true);
  assert.equal(next.watch.mode,'receipt');assert.equal(next.status,'changed');
  assert.deepEqual(s.clicks.at(-1),[90,466]);assert.equal(s.reads,reads);assert.equal(s.scans,scans);
});
test('an absent lease keeps the complete revisit window',async t=>{
  const {set,run}=await away(t);set(undefined);
  const r=await run(8);
  assert.equal(r.status,'changed');assert.equal(r.watch.mode,'revisit');
  assert.ok(r.watch.samples>=4&&r.watch.spanMs>=300);
});
for(const [name,alter,code] of [
  ['previously accepted but superseded image',({s,initial})=>{s.png=initial;},'watch-return-drift'],
  ['unknown one-bit change',({s})=>{s.png=edit(s.png,14,34);},'watch-near-duplicate'],
  ['old visit',({s,set,controller})=>set({visit:s.visit-1,signal:controller.signal}),'invalid-return-lease'],
  ['spent signal',({s,set,previous})=>set({visit:s.visit,signal:previous}),'return-lease-reused'],
  ['async approval',({set})=>set(Promise.resolve()),'invalid-return-lease'],
  ['extra target field',({s,set,controller})=>set({visit:s.visit,signal:controller.signal,text:'LEAD'}),'invalid-return-lease'],
  ['forged signal',({s,set})=>set({visit:s.visit,signal:Object.create(AbortSignal.prototype)}),'invalid-return-lease'],
  ['withdrawn before capture',({controller})=>controller.abort(),'return-lease-revoked'],
  ['different second image',({s})=>{
    const i=s.captures;s.onCapture=()=>{if(s.captures===i+2)s.png=edit(s.png,14,34);};
  },'switch-frame-changed'],
  ['replaced lock',({s,set})=>{s.onGrant=()=>set({visit:s.visit,signal:new AbortController().signal});},'return-lease-revoked'],
  ['absent at approval',({s,set})=>{s.onGrant=()=>set(undefined);},'return-lease-revoked'],
  ['denied permit',({s})=>{s.onGrant=g=>{g.allowed=false;};},'switch-not-permitted'],
  ['another visit',({s})=>{s.onGrant=()=>{s.visit++;};},'watch-visit-changed'],
  ['last grant revoked',({s,controller})=>{
    const n=s.grants;s.onGrant=()=>{if(s.grants===n+2)controller.abort();};
  },'return-lease-revoked']
])test('protected return stops before dispatch on '+name,async t=>{
  const x=await away(t);alter(x);
  const r=await x.run(8);
  assert.equal(r.reason,code,JSON.stringify(r));
  assert.equal(r.status,'handoff');assert.equal(r.dispatched,false);assert.equal(x.s.clicks.length,4);
});
for(const late of [false,true])test('freeze lost '+(late?'after input':'during final host capture')+' requires inspection',async t=>{
  const {s,controller,run}=await away(t);
  if(late)s.after=()=>controller.abort();
  else{
    const n=s.grants;s.onCapture=()=>{if(s.grants===n+2)controller.abort();};
  }
  const r=await run(8);
  assert.equal(r.reason,'return-lease-revoked',JSON.stringify(r));
  assert.equal(r.dispatched,late);assert.equal(r.status,'inspect');
  assert.equal((await run(8)).reason,'needs-reset');
  assert.equal(s.clicks.length,late?5:4);
});
test('a new planner revision during a locked return prevents input',async t=>{
  const {s,pilot}=await away(t);
  let revision=1;
  s.onGrant=()=>revision++;
  const r=await pilot.runPlanned({revision:()=>revision,allowLocal:true,
    decide:()=>({text:'LEAD',on:false})});
  assert.equal(r.watch.mode,'locked-return');assert.equal(r.reason,'goal-version-changed');
  assert.equal(r.dispatched,false);assert.equal(s.clicks.length,4);
});
test('the planner cannot supply the owner lock',async t=>{
  const {pilot}=await away(t);
  assert.throws(()=>pilot.runPlanned({returnLease:()=>({}),revision:()=>1,
    decide:()=>({text:'LEAD',on:false})}),/invalid-switch-request/);
});
