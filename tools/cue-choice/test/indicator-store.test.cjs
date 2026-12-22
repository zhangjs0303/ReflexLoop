'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path'),os=require('node:os'),fs=require('node:fs');
const {setup}=require('./transfer-fixture.cjs');
const {createSwitchPilot}=require('../switch-pilot.cjs');
const {clearIndicators}=require('../indicator-store.cjs');
const {openJournalVault}=require('../sdk.cjs');
const posix={skip:!['darwin','linux'].includes(process.platform)};
function store(t){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'rl-switch-test-'));
  t.after(()=>fs.rmSync(directory,{force:true,recursive:true}));
  return {directory,domain:'offline-test-controls-v1',retainCrops:true};
}
function start(t,memory,edit=()=>{}){
  return setup(t,{build(opts,s){
    delete opts.surfaceKey;
    edit(opts,s);s.visit=1;
    return createSwitchPilot({...opts,watchVisit:()=>s.visit,memory});
  }});
}
async function save(t,memory){
  const x=start(t,memory);await x.teach();
  assert.deepEqual(x.pilot.saveAndClose(),{saved:true});
  assert.equal(x.pilot.counts().stage,'closed');
}
function raw(memory){
  const v=openJournalVault(path.join(memory.directory,'.reflexloop-indicators'));
  try{return v.read();}finally{v.close();}
}
test('checkout keeps only a bounded pair and requires a newly reviewed change',posix,async t=>{
  const m=store(t);await save(t,m);
  const record=raw(m);
  assert.deepEqual(Object.keys(record).sort(),['at','binding','generation','kind','template']);
  assert.deepEqual(Object.keys(record.template).sort(),['dx','dy','height','off','on','outerH','outerW','width']);
  for(const k of ['off','on']){
    const patch=Buffer.from(record.template[k],'base64');
    assert.equal(patch.length,3*record.template.width*record.template.height);
    assert.ok(patch.length<=3*128*128);
  }
  assert.ok(!JSON.stringify(record).includes(m.domain));
  const {s,run,request,show,pilot}=start(t,m);
  assert.equal(raw(m).template,null);
  assert.equal(pilot.counts().stage,'recheck');
  assert.equal(pilot.counts().reader.layouts,0);
  show(3);
  const hold=await request('SOLO',true);
  assert.deepEqual([hold.status,hold.stage,hold.route,s.reads,s.clicks.length],['already','recheck','agent',2,0]);
  const check=await run(3);
  assert.deepEqual([check.status,check.stage,check.route,s.reads,s.clicks.length],['changed','active','agent',4,1]);
  const next=await request('ECHO',true);
  assert.deepEqual([next.route,next.status,s.reads,s.clicks.length],['local','changed',4,2]);
  assert.equal(pilot.saveAndClose().saved,true);
  assert.deepEqual(raw(m).template,record.template);
});
test('a family that reversed its meaning cannot act or survive the restart',posix,async t=>{
  const m=store(t);await save(t,m);
  const {s,run,show,pilot}=start(t,m,opts=>{
    const read=opts.readState;
    opts.readState=q=>{const r=read(q);return {...r,on:!r.on};};
  });
  show(3);
  const r=await run(3);
  assert.equal(r.reason,'switch-shadow-disagreement');
  assert.equal(s.clicks.length,0);assert.equal(s.reads,1);
  assert.throws(()=>pilot.saveAndClose(),/indicator-not-saveable/);
  assert.equal(start(t,m).pilot.counts().stage,'cold');
});
test('a wrong scope cannot read or destroy the prior record',posix,async t=>{
  const m=store(t);await save(t,m);
  assert.throws(()=>start(t,{...m,domain:'another'}),/indicator-domain-mismatch/);
  assert.throws(()=>start(t,{...m,retainCrops:false}),/invalid-indicator-options/);
  assert.equal(start(t,m).pilot.counts().stage,'recheck');
});
test('a second checkout invalidates an older writer and explicit erasure revokes checkout',posix,async t=>{
  const m=store(t),first=start(t,m);await first.teach();
  const second=start(t,m);
  assert.throws(()=>first.pilot.saveAndClose(),/indicator-checkout-lost/);
  await second.teach();
  clearIndicators(m.directory);
  assert.throws(()=>second.pilot.saveAndClose(),/indicator-checkout-lost/);
  assert.equal(raw(m),null);
});
test('a canceled checkout and an unpromoted shadow leave no usable skill',posix,async t=>{
  const m=store(t);await save(t,m);
  const r=start(t,m);r.pilot.close();
  const q=start(t,m);assert.equal(q.pilot.counts().stage,'cold');
  await q.teach(2);assert.throws(()=>q.pilot.saveAndClose(),/indicator-not-saveable/);
  assert.equal(raw(m).template,null);
});
test('changed owner prevents saving even after promotion',posix,async t=>{
  const m=store(t),x=start(t,m);await x.teach();
  x.s.account='other';
  assert.throws(()=>x.pilot.saveAndClose());
  assert.equal(raw(m).template,null);
});
test('expired indicators are discarded before the first request',posix,async t=>{
  const m=store(t);await save(t,m);
  const v=openJournalVault(path.join(m.directory,'.reflexloop-indicators'));
  try{v.save({...v.read(),at:Date.now()-86400000});}finally{v.close();}
  assert.equal(start(t,m).pilot.counts().stage,'cold');
  assert.equal(raw(m).template,null);
});
