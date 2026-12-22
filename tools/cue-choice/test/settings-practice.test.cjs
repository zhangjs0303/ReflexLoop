'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createPractice,demo}=require('../practice.cjs');
let chromium;
try{({chromium}=require('playwright'));}catch(e){if(process.env.REPLAY_VIEWER||e.code!=='MODULE_NOT_FOUND')throw e;}
const gated={skip:!chromium,timeout:60000};
test('headless settings accept fresh labels and a changed mind after an overlay',gated,async t=>{
  const s=await createPractice({names:[['Web','API','DB','Jobs'],['Log','Ops','Build'],['East','West','Day','Night']]});
  t.after(()=>s.close());
  for(const [panel,i,on,notice] of demo){
    const text=s.names['ABC'.indexOf(panel)][i];
    const e=await s.run({panel,text,on,notice});
    assert.equal(e.correct,true,JSON.stringify(e));
    assert.equal(e.teacherReads,e.step<=3?2:0);
    assert.equal(e.result.route,e.step<=3?'agent':notice==='show'?'none':'local');
  }
  assert.deepEqual(s.log[7].events,[]);
  assert.equal(s.log[7].result.stage,'suspended');
  assert.equal(s.log[8].result.watch.mode,'restored');
  assert.deepEqual(s.log[8].events.map(e=>e.text),['Night']);
  assert.equal(s.counts().reader.layouts,3);
});
test('a second row may teach the inverse direction and a new third row must confirm',gated,async t=>{
  const s=await createPractice();t.after(()=>s.close());
  for(const [text,on,stage] of [['API',true,'observed'],['TLS',false,'shadow'],['DNS',true,'active']]){
    const e=await s.run({panel:'A',text,on});
    assert.equal(e.result.stage,stage,JSON.stringify(e));
  }
  const e=await s.run({panel:'B',text:'Mail',on:true});
  assert.equal(e.result.route,'local');assert.equal(e.correct,true);
});
test('Chromium reader discards stale images, duplicate and obscured labels',gated,async t=>{
  const {openSettings}=require('../settings-fixture.cjs');
  const app=await openSettings();t.after(()=>app.close());
  const png=await app.page.screenshot();
  const scan=await app.labels(png);
  assert.deepEqual(scan.lines.map(l=>l.text),['API','DNS','TLS','VPN']);
  assert.deepEqual(Object.keys(scan.lines[0]).sort(),['confidence','height','text','width','x','y']);
  await app.page.locator('label').first().evaluate(el=>el.textContent='DNS');
  await assert.rejects(app.labels(png),/web-mark-frame/);
  await assert.rejects(app.labels(await app.page.screenshot()),/web-targets-unavailable/);
  await app.page.locator('label').first().evaluate(el=>{
    el.textContent='API';
    const cover=document.createElement('span');
    cover.style.cssText='position:absolute;background:black;inset:0;z-index:10;pointer-events:none';
    document.body.append(cover);
  });
  await assert.rejects(app.labels(await app.page.screenshot()),/web-targets-unavailable/);
});
test('the command surface rejects malformed labels without launching a browser',async()=>{
  await assert.rejects(createPractice({names:[['A','B','C','a'],['X','Y','Z'],['Q','R','S','T']]}));
});
test('fresh web labels with no decorative bars or Apple Vision',gated,async t=>{
  const {openSettings}=require('../settings-fixture.cjs');
  const app=await openSettings(),pilot=app.connect({edgeTolerance:true,learnFromPeers:true});
  t.after(async()=>{pilot.close();await app.close();});
  await app.page.locator('aside').evaluateAll(elements=>elements.forEach(el=>el.remove()));
  assert.equal(await app.page.locator('aside').count(),0);
  for(const text of ['API','VPN','DNS']){
    const r=await pilot.run({text,on:true,allowLocal:true});
    assert.equal(r.status,'changed',JSON.stringify(r));
  }
  await app.show(2);
  const r=await pilot.run({text:'Mint',on:true,allowLocal:true});
  assert.equal(r.route,'local');assert.equal(r.status,'changed',JSON.stringify(r));
  const {events,rows}=await app.read();
  assert.equal(events.at(-1).text,'Mint');assert.ok(rows.find(r=>r.text==='Mint').on);
});
test('two plausible mark columns are ambiguous even with perfect DOM labels',gated,async t=>{
  const {openSettings}=require('../settings-fixture.cjs');
  const app=await openSettings(),pilot=app.connect({edgeTolerance:true,learnFromPeers:true});
  t.after(async()=>{pilot.close();await app.close();});
  await app.page.locator('aside').evaluateAll(list=>list.forEach(el=>el.style.cssText=
    'flex:none;width:52px;min-width:52px;height:52px;background:#222'));
  const r=await pilot.run({text:'API',on:true,allowLocal:true});
  assert.equal(r.status,'handoff');assert.equal(r.reason,'unknown-mark-layout');
  assert.equal((await app.read()).events.length,0);
});
test('preparation has separate accounting and no target or teacher read',gated,async t=>{
  const s=await createPractice();
  t.after(()=>s.close());
  for(const text of ['API','VPN','DNS'])await s.run({panel:'A',text,on:true});
  await assert.rejects(s.prepare({op:'prepare',panel:'B',text:'Mail'}));
  const ready=await s.prepare({op:'prepare',panel:'B'});
  assert.equal(ready.result.status,'prepared');
  assert.equal(s.log.length,3);
  assert.equal(ready.teacherReads,0);assert.deepEqual(ready.events,[]);
  const e=await s.run({panel:'B',text:'Mail',on:true});
  assert.ok(e.correct);
  assert.equal(e.result.watch.mode,'prepared');
  assert.equal(e.result.preparation.elapsedMs,ready.result.elapsedMs);
  assert.equal(e.result.raster.pinned,2);assert.ok(e.result.raster.reused>=3);
});
test('stdio remembers only by request and checks a fresh target after restart',
  {...gated,skip:gated.skip||!['linux','darwin'].includes(process.platform)},async t=>{
    const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
    const {spawnSync}=require('node:child_process');
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rl-stdio-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    function run(status,...requests){
      const r=spawnSync(process.execPath,[require.resolve('../practice.cjs'),'--stdio','--memory',dir],
        {input:requests.map(x=>JSON.stringify(x)).join('\n')+'\n',encoding:'utf8',timeout:20000});
      assert.equal(r.status,status,r.stderr||r.stdout);
      return r.stdout.trim().split('\n').map(line=>JSON.parse(line));
    }
    const remember={op:'remember'};
    const act=(panel,text,on=true)=>({panel,text,on});
    const initial=run(0,act('A','TLS',false),act('A','VPN'),act('A','DNS'),remember);
    assert.equal(initial[0].stage,'cold');assert.equal(initial.at(-1).saved,true);
    const [ready,skip,check,local]=run(0,act('B','Push'),act('B','Mail'),act('C','Gold',false));
    assert.equal(ready.stage,'recheck');
    assert.deepEqual([skip.result.stage,skip.result.status,skip.events.length],['recheck','already',0]);
    assert.deepEqual([check.result.stage,check.teacherReads,check.correct],['active',2,true]);
    assert.deepEqual([local.result.route,local.teacherReads,local.correct],['local',0,true]);
    const [again,failed]=run(1,remember);
    assert.equal(again.stage,'cold');assert.equal(failed.error,'memory-save-failed');
  });
test('protected returns accelerate only the two exact revisits in settings practice',gated,async t=>{
  const s=await createPractice({lockedReturns:true});
  t.after(()=>s.close());
  for(const [panel,i,on,notice] of demo){
    const e=await s.run({panel,text:s.names['ABC'.indexOf(panel)][i],on,notice});
    assert.ok(e.correct,JSON.stringify(e));assert.ok(e.requestMs>=e.elapsedMs);
    assert.equal(e.result.watch.mode==='locked-return',e.step>=10);
    if(e.step>=10){
      assert.equal(e.teacherReads,0);assert.equal(e.result.watch.samples,2);
      assert.equal(e.events.length,1);assert.equal(e.events[0].trusted,true);
    }
  }
  assert.equal(s.log[7].result.status,'handoff');assert.equal(s.log[7].events.length,0);
  assert.equal(s.log[8].result.watch.mode,'restored');
});
