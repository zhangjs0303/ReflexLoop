'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {setup}=require('./transfer-fixture.cjs');
const {createSwitchPilot}=require('../switch-pilot.cjs');
function peers(t,flag=true){
  return setup(t,{build:options=>createSwitchPilot({...options,learnFromPeers:flag})});
}
test('two separate same-direction requests and one independent shadow suffice',async t=>{
  const {request,show,s}=peers(t);
  for(const [text,stage] of [['BASS','observed'],['WAVE','shadow'],['LEAD','active']]){
    const r=await request(text,true);
    assert.deepEqual([r.status,r.stage,r.route],['changed',stage,'agent']);
  }
  assert.equal(s.clicks.length,3);
  show(5);const r=await request('PINK',false);
  assert.deepEqual([r.route,r.status,r.binding,s.reads],['local','changed','transfer',6]);
});
test('an already-satisfied request is not evidence and does not break pixel continuity',async t=>{
  const {request,s}=peers(t);
  await request('LEAD',true);
  const held=await request('LEAD',true);
  assert.deepEqual([held.status,held.stage,s.clicks.length],['already','observed',1]);
  assert.equal((await request('BASS',true)).stage,'shadow');
  assert.equal((await request('TONE',true)).stage,'active');
});
test('testing the two learning rows again cannot count as a held-out check',async t=>{
  const {request,s}=peers(t);
  for(const [text,on,stage] of [
    ['TONE',true,'observed'],['WAVE',true,'shadow'],['TONE',false,'shadow'],
    ['WAVE',false,'shadow'],['WAVE',true,'shadow'],['LEAD',true,'active']
  ]){
    const r=await request(text,on);assert.equal(r.stage,stage);assert.equal(r.route,'agent');
  }
  assert.equal(s.reads,12);
});
test('a wrong postcondition on the second label cannot be learned',async t=>{
  const {request,s}=peers(t);await request('BASS',true);
  const original=s.png;s.after=()=>s.png=original;
  const bad=await request('LEAD',true);
  assert.equal(bad.status,'inspect');
  assert.equal((await request('TONE',true)).reason,'needs-reset');
});
test('default keeps the inverse-pair requirement',async t=>{
  const {request}=peers(t,false);
  for(const text of ['BASS','LEAD','TONE','WAVE']){
    const r=await request(text,true);assert.equal(r.stage,'observed');
  }
});
test('an independent holdout must actually change state',async t=>{
  const {request}=peers(t);
  await request('BASS',true);await request('LEAD',true);
  const r=await request('TONE',false);assert.equal(r.stage,'shadow');assert.equal(r.status,'already');
});
test('a peer option does not activate an unverified family',()=>{
  assert.throws(()=>createSwitchPilot({learnFromPeers:true}),/invalid-switch-pilot/);
});
