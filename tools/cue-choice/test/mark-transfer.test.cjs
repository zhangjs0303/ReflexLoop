'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {rgbPlane}=require('../sdk.cjs');
const {trace,html,image,edit,setup}=require('./transfer-fixture.cjs');
const {record,render}=require('../marked-demo.cjs');
test('true first visit, revisit, no-op and new indicator in a previously seen view',async t=>{
  const {s,pilot,teach,show,run}=setup(t);await teach();
  for(let i=3;i<10;i++){
    const step=trace.steps[i];
    if(i!==4&&i!==6)show(i);
    const scans=s.scans,clicks=s.clicks.length;
    const r=await run(i);
    assert.deepEqual([r.route,r.status,r.binding,r.dispatched,r.reason],
      [step.route,step.status,step.binding,!!step.click,step.reason],JSON.stringify(r));
    assert.equal(s.reads,6);assert.equal(s.scans-scans,step.locatorScans);
    assert.equal(s.clicks.length-clicks,Number(!!step.click));
    assert.ok(rgbPlane(s.png).pixels.equals(rgbPlane(image(step.after)).pixels));
    if(i===8)assert.equal(pilot.counts().reader.layouts,3);
  }
  assert.equal(s.clicks.length,8);
});
for(const n of [1,2,3])test('no new surface binding before promotion and explicit opt-in '+n,async t=>{
  const {s,teach,run,show}=setup(t);await teach(n);show(3);
  const r=await run(3,{allowLocal:n!==3});
  assert.equal(r.status,'handoff');assert.equal(s.clicks.length,n);assert.equal(s.reads,2*n);
});
for(const [label,tamper] of [
  ['one weak OCR line',s=>s.onScan=lines=>lines[1].confidence=.89],
  ['duplicate nearby name',s=>s.onScan=lines=>lines[1].text='SOLO'],
  ['ambiguous alternate orientation',s=>s.onScan=lines=>lines.push(...lines.map(l=>({...l,x:693,text:l.text+'2'})))],
  ['label over the control',s=>s.onScan=lines=>lines[1].x=620],
  ['unknown glyph on another row',s=>s.png=edit(s.png,637,179)],
  ['changed view during OCR',s=>s.onScan=()=>s.key='rotated'],
  ['account changed during OCR',s=>s.onScan=()=>s.account='other'],
  ['no family grant',s=>s.onGrant=g=>delete g.sameMarkFamily],
  ['revoked on final check',s=>{let n=0;s.onGrant=g=>g.sameMarkFamily=++n===1;}],
  ['layout token changed during last check',s=>{let n=0;s.onGrant=()=>{if(++n===2)s.key='changed';};}]
])test('stop before transfer input on '+label,async t=>{
  const {s,teach,run,show}=setup(t);await teach();show(3);tamper(s);
  const r=await run(3);
  assert.equal(r.status,'handoff',JSON.stringify(r));assert.equal(r.dispatched,false);
  assert.equal(s.clicks.length,3);assert.equal(s.reads,6);
});
test('a known panel cannot quietly renew on a one-bit change',async t=>{
  const {s,teach,run,show}=setup(t);await teach();show(3);
  assert.equal((await run(3)).status,'changed');const scans=s.scans;
  s.png=edit(s.png,14,56);s.epoch++;
  const r=await run(4);
  assert.equal(r.reason,'mark-layout-changed');assert.equal(s.scans,scans);assert.equal(s.clicks.length,4);
});
test('inspect after an unrelated effect, no repeat click',async t=>{
  const {s,teach,run,show}=setup(t);await teach();show(5);
  s.after=()=>s.png=edit(s.png,882,36);
  const r=await run(5);assert.equal(r.status,'inspect');assert.equal(r.dispatched,true);
  assert.equal((await run(5)).reason,'needs-reset');assert.equal(s.clicks.length,4);
});
test('bounded to four authorized layouts, no eviction by a fifth',async t=>{
  const {s,teach,run,show}=setup(t);await teach();
  for(let j=0;j<4;j++){
    show(3,'v'+j);const r=await run(3);assert.equal(r.status,j===3?'handoff':'changed');
  }
  assert.equal(s.clicks.length,6);
});
test('the ten-step public trace is reproducible',()=>{
  assert.equal(render(trace),html);
  assert.deepEqual(trace.steps.map(s=>s.teacherReads),[2,2,2,0,0,0,0,0,0,0]);
  assert.deepEqual(trace.steps.map(s=>s.pixels),[484,484,484,484,0,484,484,484,484,0]);
});
let chromium;
try{({chromium}=require('playwright'));}catch(e){if(process.env.REPLAY_VIEWER||e.code!=='MODULE_NOT_FOUND')throw e;}
test('isolated Chromium, native OCR, first-visit input and exact revisit', {
  skip:!chromium||process.platform!=='darwin',timeout:90000},async()=>{
  const result=await record({transfer:true});
  assert.deepEqual(JSON.parse(JSON.stringify(result.steps)),trace.steps);
});
test('a narrower OCR box losing a row cannot silently approve the remaining controls',async t=>{
  const {s,run}=setup(t);s.onScan=lines=>lines.forEach(l=>l.width=120);
  const r=await run(0);assert.equal(r.reason,'mark-inventory-not-approved');
  assert.equal(s.clicks.length+s.reads,0);
});
