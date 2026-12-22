'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {trace,setup,edit}=require('./transfer-fixture.cjs');
const {createSwitchPilot}=require('../switch-pilot.cjs');
const {record}=require('../marked-demo.cjs');
function start(t,ownerEpoch=false){
  const x=setup(t,{ownerEpoch,build(opts,s){
    s.visit=120;s.ids=[];
    s.onGrant=(g,id)=>s.ids.push(id);
    delete opts.surfaceKey;
    return createSwitchPilot({...opts,watchVisit:()=>s.visit});
  }});
  const navigate=i=>{x.s.visit++;x.show(i);};
  return {...x,navigate};
}
test('stable views use visual IDs, including a return after a verified change',async t=>{
  const {s,navigate,run}=start(t);
  for(let i=0;i<10;i++){
    if([3,5,7,8,9].includes(i))navigate(i);
    const before=s.ids.length;
    const r=await run(i);
    assert.equal(r.status,trace.steps[i].status,JSON.stringify(r));
    if(i<9){
      const id=[1,1,1,2,2,3,3,2,1][i];
      assert.equal(r.watch.id,id);
      assert.deepEqual([...new Set(s.ids.slice(before))],['watch-'+id]);
      assert.ok([1,2,4,6].includes(i)?r.watch.samples===1:r.watch.samples>=4);
    }else{
      assert.equal(r.reason,'watch-near-duplicate');
      assert.equal(s.ids.length,before);assert.equal(s.clicks.length,8);
    }
  }
  assert.equal(s.reads,6);assert.equal(s.scans,3);
});
test('a coarse match with a small changed glyph trips the independent detail check',async t=>{
  const {s,run}=start(t);
  assert.equal((await run(0)).status,'changed');
  assert.equal((await run(1)).status,'changed');
  // 3x3 patch between the coarse grid samples, visible at the detail resolution.
  s.png=edit(s.png,14,34,3);s.epoch++;
  const r=await run(2);assert.equal(r.status,'handoff');
  assert.equal(r.watch.id,1);assert.equal(r.reason,'watch-detail-change',JSON.stringify(r));
  assert.equal(r.watch.alert,'detail');assert.ok(r.watch.box.changed>=5);
  assert.equal(s.clicks.length,2);assert.equal(s.reads,4);
});
test('full resolution catches a tiny change even when both Watch resolutions agree',async t=>{
  const {s,run,teach}=start(t);await teach(2);
  s.png=edit(s.png,14,34);s.epoch++;
  const r=await run(2);
  assert.equal(r.reason,'watch-unverified-frame');assert.equal(s.clicks.length,2);
});
test('an unannounced navigation is not a new grant',async t=>{
  const {s,show,run,teach}=start(t);await teach();show(3);
  const r=await run(3);assert.equal(r.reason,'watch-unexpected-panel');
  assert.equal(s.reads,6);assert.equal(s.clicks.length,3);
});
test('transition during the stability interval stops before the first observation',async t=>{
  const {s,run}=start(t);s.onCapture=()=>{if(s.captures===2){s.png=edit(s.png,209,14);s.epoch++;}};
  const r=await run(0);assert.equal(r.status,'handoff');
  assert.equal(s.reads+s.clicks.length+s.grants,0);
});
test('coarse routing never substitutes for the final permission check',async t=>{
  const {s,navigate,teach,run}=start(t);await teach();navigate(5);
  let n=0;s.onGrant=()=>{if(++n===2)s.visit++;};
  const r=await run(5);assert.equal(r.reason,'watch-visit-changed');
  assert.equal(s.clicks.length,3);
});
test('no fallback to remembered address after a session switch',async t=>{
  const {s,teach,run}=start(t);await teach();s.account='someone-else';
  const r=await run(0);assert.equal(r.status,'handoff');assert.equal(s.clicks.length,3);
});
test('reject stale navigation numbers after a visit and before an OCR read',async t=>{
  const {s,teach,run,navigate}=start(t);await teach();navigate(3);s.visit-=2;
  const n=s.scans,r=await run(3);assert.equal(r.reason,'watch-invalid-visit');
  assert.equal(s.scans,n);assert.equal(s.clicks.length,3);
});
test('a request must cover settling time within its dispatch budget',async t=>{
  const {s,run}=start(t);
  const r=await run(0,{dispatchWithinMs:150,timeoutMs:3000});
  assert.equal(r.reason,'dispatch-expired');assert.equal(r.dispatched,false);
  assert.equal(s.reads+s.clicks.length,0);
  await new Promise(resolve=>setTimeout(resolve,50));
});
test('the surface identity provider and navigation provider cannot both be active',t=>{
  assert.throws(()=>setup(t,{build:opts=>createSwitchPilot({...opts,watchVisit:()=>1})}),/invalid-switch-pilot/);
});
let chromium;
try{({chromium}=require('playwright'));}catch(e){if(process.env.REPLAY_VIEWER||e.code!=='MODULE_NOT_FOUND')throw e;}
test('native OCR and Watch agree on first visits and the browser receives no stale input', {
  skip:!chromium||process.platform!=='darwin',timeout:90000},async()=>{
  const result=await record({watch:true});
  assert.deepEqual(result.steps.slice(0,9).map(s=>s.watch.id),[1,1,1,2,2,3,3,2,1]);
  assert.equal(result.steps[9].reason,'watch-near-duplicate');
  assert.deepEqual(result.steps.map(s=>s.click),trace.steps.map(s=>s.click));
});
test('the offline bilingual viewer includes only observed traces',()=>{
  const fs=require('node:fs'),path=require('node:path');
  const html=fs.readFileSync(path.join(__dirname,'../samples/watch-panels.html'),'utf8').replace(/\r\n/g,'\n');
  const saved=JSON.parse(html.split('const {steps,pictures}=')[1].split(';\n')[0]);
  assert.equal(require('../marked-demo.cjs').render(saved),html);
  assert.equal(saved.source,'offline-watched-surfaces');
  assert.equal(saved.teacher,'scripted-pixel-reader');
  assert.deepEqual(saved.steps.map(s=>s.watch.id),[1,1,1,2,2,3,3,2,1,4]);
  assert.deepEqual(saved.steps.map(s=>s.teacherReads),[2,2,2,0,0,0,0,0,0,0]);
  assert.deepEqual(saved.steps.map(s=>s.click),trace.steps.map(s=>s.click));
  assert.equal(saved.steps[9].reason,'watch-near-duplicate');
  assert.ok(saved.steps.every(s=>s.elapsedMs>0));
});
test('a single pre-input interruption is reversible only by a newly authorized fresh request',async t=>{
  const {s,run,teach,request}=start(t);await teach();
  const clean=Buffer.from(s.png);
  s.png=edit(s.png,14,34,3);s.epoch++;
  const stopped=await request('TONE',true);
  assert.equal(stopped.stage,'suspended');assert.equal(stopped.status,'handoff');
  assert.equal(s.clicks.length,3);
  s.png=clean;s.epoch++;
  const grants=s.grants;
  const fresh=await request('WAVE',true);
  assert.equal(fresh.stage,'active',JSON.stringify(fresh));
  assert.equal(fresh.watch.mode,'restored');assert.ok(fresh.watch.samples>=4);
  assert.equal(fresh.route,'local');assert.equal(s.grants-grants,2);
  assert.deepEqual(s.clicks.slice(3),[[90,466]]);assert.equal(s.reads,6);
});
for(const invalid of ['still-open','changed','stale','rollback','visit','authorization','account']){
  test('resume refuses '+invalid+' and discards the skill',async t=>{
    // PixelPage normally hashes bytes into the version. Force a host-only
    // interaction epoch to exercise reuse of an identical version with new pixels.
    const {s,request,teach,pilot}=start(t,invalid==='stale');await teach();const clean=s.png;
    s.png=edit(clean,14,34,3);s.epoch++;
    assert.equal((await request('TONE',true)).stage,'suspended');
    if(invalid!=='still-open')s.png=clean;
    if(invalid!=='stale')s.epoch++;
    if(invalid==='rollback')s.epoch-=2;
    if(invalid==='visit')s.visit++;
    if(invalid==='changed')s.png=edit(clean,14,33);
    if(invalid==='authorization')s.onGrant=g=>g.allowed=false;
    if(invalid==='account')s.account='other';
    const r=await request('WAVE',true);
    assert.equal(r.status,'handoff');assert.equal(r.stage,'cold',invalid);
    assert.equal(s.clicks.length,3);assert.equal(s.reads,6);
    assert.equal(pilot.counts().reader,undefined);
  });
}

test('both speculative paths skip a near copy, without bypassing the final veto',async t=>{
  const {s,teach,show,run,pilot}=setup(t,{build(options,s){
    s.visit=1;
    delete options.surfaceKey;
    const recognize=require('../pixel-labels.cjs').createPixelLabels({recognize:options.recognize});
    return createSwitchPilot({...options,recognize,watchVisit:()=>s.visit});
  }});
  await teach();
  for(const i of [3,5,7,8]){
    s.visit++;show(i);
    assert.equal((await run(i)).status,'changed');
  }
  const {scans,grants}=s;
  s.visit++;show(9);
  const seen=await pilot.observeVisit({until:new AbortController().signal,readLayout:true,maxFrames:2});
  assert.equal(seen.status,'observed');
  assert.equal(seen.layoutMs,0);
  const result=await pilot.runPlanned({decide:()=>({text:'GOLD',on:true}),revision:()=>1,
    visitTicket:seen.ticket,allowLocal:true,earlyLayout:true});
  assert.equal(result.reason,'watch-near-duplicate');
  assert.equal(result.status,'handoff');
  assert.equal(result.timing.speculativeMs,0);
  assert.equal(s.scans,scans);
  assert.equal(s.grants,grants);
  assert.equal(result.dispatched,false);
});
