'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {setup}=require('./transfer-fixture.cjs');
const {createSwitchPilot}=require('../switch-pilot.cjs');

function direct(t){
  return setup(t,{build(options,s){
    delete options.surfaceKey;
    s.visit=1;
    const read=options.readState;
    return createSwitchPilot({...options,alwaysAsk:true,watchVisit:()=>s.visit,
      readState:frame=>{
        const answer=read(frame);
        return s.reverse?{...answer,on:!answer.on}:answer;
      }});
  }});
}

test('alwaysAsk binds new geometry but asks twice even for a previously verified no-op',async t=>{
  const {teach,s,show,run,request,pilot}=direct(t);
  await teach();
  s.visit++;show(3);
  const b=await run(3,{allowLocal:false});
  assert.equal(b.status,'changed',JSON.stringify(b));
  assert.equal(b.binding,'transfer');
  assert.equal(b.route,'agent');
  assert.equal(s.reads,8);
  const repeated=await request('SOLO',true);
  assert.equal(repeated.status,'already');
  assert.equal(repeated.route,'agent');
  assert.equal(s.reads,10);
  assert.equal(s.clicks.length,4);
  assert.equal(pilot.counts().localChanges+pilot.counts().localSkips,0);
  assert.throws(()=>request('SOLO',true,{transferMode:'local'}),/invalid-transfer-mode/);
});

test('a mistaken teacher cannot override an exact visual disagreement on a new panel',async t=>{
  const {teach,s,show,run}=direct(t);
  await teach();
  s.visit++;show(3);s.reverse=true;
  const out=await run(3,{allowLocal:false});
  assert.equal(out.status,'handoff',JSON.stringify(out));
  assert.equal(out.reason,'switch-shadow-disagreement');
  assert.equal(s.reads,7);
  assert.equal(s.clicks.length,3);
});
