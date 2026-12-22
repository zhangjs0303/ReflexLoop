'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {encodePlane}=require('../sdk.cjs');
const {createSheetReader}=require('../sheet-reader.cjs');
const {createScreenRows}=require('../screen-rows.cjs');
const {createSwitchPilot}=require('../switch-pilot.cjs');
const {setup}=require('./transfer-fixture.cjs');
const columns=['Name','Value'];
const labels=['BASS','LEAD','TONE','WAVE'];
function paint(values=['2','1','3','4'],keys=labels,header=columns){
  const width=300,height=240,pixels=Buffer.alloc(3*width*height,255),lines=[];
  const rows=[header,...values.map((v,i)=>[keys[i],v])];
  rows.forEach((row,i)=>row.forEach((text,j)=>{
    const x=20+j*150,y=12+i*45;
    // Opaque glyph stand-ins have unique pixels, with the same dimensions.
    for(let k=0;k<20;k++)for(let l=0;l<54;l++){
      const code=text.charCodeAt(l%text.length);
      pixels.writeUIntBE(code*257,3*((y+k)*width+x+l),3);
    }
    lines.push({x,y,width:54,height:20,text,confidence:1});
  }));
  return {png:encodePlane({width,height,pixels}).png,scan:{width,height,lines:lines.reverse()}};
}
test('OCR order is irrelevant and an accepted exact crop may move to another row',async()=>{
  const a=paint(),b=paint(['4','2','1','3'],labels.slice().reverse());
  let calls=0;
  const r=createSheetReader({columns,reuseCells:true,recognize:()=>{calls++;return a.scan;}});
  const first=await r.read(a.png);
  assert.deepEqual(first.rows.map(r=>r.values.Value),[2,1,3,4]);
  const second=await r.read(a.png);assert.equal(calls,2);
  assert.throws(()=>first.accept(),/sheet-stale/);
  second.accept();
  const local=await r.read(b.png);
  assert.deepEqual(local.stats,{cells:10,hits:10,ocr:false});
  assert.deepEqual(local.rows.map(r=>r.values.Value),[4,2,1,3]);
  assert.deepEqual(local.rows.map(r=>r.text),labels.slice().reverse());
  r.clear();assert.throws(()=>local.accept(),/sheet-stale/);
  r.close();await assert.rejects(r.read(a.png),/sheet-unavailable/);
});
test('a fresh cell requires a new scan and conflicting OCR clears the entire cache',async()=>{
  const a=paint(),b=paint(['2','7','3','4']);
  let scan=a.scan;
  const r=createSheetReader({columns,reuseCells:true,recognize:()=>scan});
  (await r.read(a.png)).accept();
  scan=b.scan;
  scan.lines.find(l=>l.text==='3').text='8';
  await assert.rejects(r.read(b.png),/sheet-conflict/);
  scan=a.scan;
  assert.equal((await r.read(a.png)).stats.hits,0);
});
for(const [why,edit,reason] of [
  ['missing cell',a=>a.scan.lines.pop(),/sheet-count/],
  ['duplicate location',a=>a.scan.lines[0]=a.scan.lines[1],/sheet-grounding/],
  ['wrong header',a=>a.scan.lines.at(-1).text='Owner',/sheet-header/],
  ['low confidence',a=>a.scan.lines[0].confidence=.91,/sheet-weak/],
  ['bad date',a=>a.scan.lines[0].text='2026-02-29',/sheet-value/],
  ['full-width label',a=>a.scan.lines[1].text='ＢＡＳＳ',/sheet-text/],
  ['ambiguous label',a=>a.scan.lines[1].text='Bass',/sheet-duplicate/],
  ['inconsistent field type',a=>a.scan.lines[0].text='true',/sheet-type/],
  ['a changed OCR buffer',()=>{},/sheet-mutated/]
]){
  test('reject '+why,async()=>{
    const a=paint();edit(a);
    const r=createSheetReader({columns,recognize:png=>{
      if(why==='a changed OCR buffer')png[30]^=1;
      return a.scan;
    }});
    await assert.rejects(r.read(a.png),reason);
  });
}
function attach(t,parallelViews=false){
  const x=setup(t,{build(opts,s){
    delete opts.surfaceKey;s.visit=1;
    if(parallelViews){
      const original=opts.recognize;
      opts.recognize=require('../pixel-labels.cjs').createPixelLabels({recognize:async(png,opts)=>{
        const scan=original(png,opts);
        await s.waitForOCR?.(opts);
        return scan;
      }});
    }
    return createSwitchPilot({...opts,watchVisit:()=>s.visit});
  }});
  const a=paint(),b=paint(['2','9','3','4']);
  const state={source:a,version:0,decisions:0,approvals:0,scans:0,reads:0};
  const change=()=>{state.source=b;};
  const habit=createScreenRows({pilot:x.pilot,columns,reuseCells:true,parallelViews,
    revision:()=>state.version,capture:()=>{state.reads++;return state.source.png;},
    recognize:async()=>{state.scans++;await state.onScan?.();return state.scan??a.scan;},
    decide:task=>{state.decisions++;state.onDecide?.();return task.rows[1].text;},
    approve:()=>{state.approvals++;state.onApproval?.();return true;}});
  t.after(()=>habit.close());
  const request=options=>habit.run({instruction:'preview the smallest number',on:true,
    allowLocal:true,reuseChoice:true,...options});
  return {...x,state,change,habit,request};
}
test('unchanged sheet is rechecked after OCR, before input, and before learning',async t=>{
  const {s,request,state}=attach(t);
  const r=await request();
  assert.equal(r.status,'changed',JSON.stringify(r));
  assert.equal(r.choice.verified,1);assert.equal(r.sheet.captures,4);
  assert.ok(r.wallMs>=r.sheet.initialMs+r.elapsedMs);
  assert.equal(s.clicks.length,1);
  const same=await request();
  assert.equal(same.status,'already');assert.equal(same.sheet.ocr,false);
  assert.equal(same.sheet.captures,3);assert.equal(state.scans,1);assert.equal(s.clicks.length,1);
});
test('updated source during OCR stops before planning, including when revision did not advance',async t=>{
  const {s,state,change,request}=attach(t);
  state.onScan=change;
  const r=await request();
  assert.equal(r.reason,'goal-source-changed');assert.equal(r.status,'handoff');
  assert.equal(state.decisions,0);assert.equal(s.clicks.length,0);
});
for(const when of ['onDecide','onApproval','last grant']){
  test('a changed source at '+when+' cannot send an input',async t=>{
    const {s,request,state,change}=attach(t);
    if(when==='last grant')s.onGrant=()=>{if(s.grants===3)change();};
    else state[when]=change;
    const r=await request();
    assert.equal(r.reason,'goal-source-changed');assert.equal(r.status,'handoff');
    assert.equal(r.choice.accepted,false);assert.equal(r.dispatched,false);assert.equal(s.clicks.length,0);
  });
}
test('changed source after input quarantines the session and never counts as evidence',async t=>{
  const {s,request,change}=attach(t);
  s.after=change;
  const r=await request();
  assert.equal(r.reason,'goal-source-changed');assert.equal(r.status,'inspect');
  assert.equal(r.dispatched,true);assert.equal(r.choice.verified,0);
  await assert.rejects(request(),/screen-rows-unavailable/);
  assert.equal(s.clicks.length,1);
});
test('a stale source also vetoes an already-satisfied goal without replaying it',async t=>{
  const {s,request,state,change}=attach(t);
  await request();state.onDecide=change;
  const r=await request();
  assert.equal(r.reason,'goal-source-changed');assert.equal(r.choice.accepted,false);
  assert.equal(s.clicks.length,1);
});
test('new task on unchanged source cannot reuse the old revision',async t=>{
  const {s,state,request}=attach(t);state.onScan=()=>state.version++;
  const r=await request();
  assert.equal(r.reason,'goal-version-changed');assert.equal(state.decisions,0);
  assert.equal(s.clicks.length,0);
});
test('slow recognition consumes the input window, cannot enqueue work later or unlock early',async t=>{
  const {s,state,request}=attach(t);
  let release;
  state.onScan=()=>new Promise(resolve=>{release=resolve;});
  const waiting=request({dispatchWithinMs:120});
  await assert.rejects(request(),/screen-rows-unavailable/);
  const r=await waiting;
  assert.equal(r.reason,'dispatch-expired');assert.equal(r.pendingHost,true);
  release();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(state.decisions,0);assert.equal(s.clicks.length,0);
  await assert.rejects(request(),/screen-rows-unavailable/);
});
let browser;
try{browser=require('playwright').chromium;}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}
test('native OCR reads the Canvas source and independently locates controls on a new layout',
  {skip:process.platform!=='darwin'||!browser,timeout:60000},async()=>{
    const r=await require('../row-practice.cjs').practice({screen:true});
    assert.deepEqual(r.entries.map(e=>e.sheet.ocr),[true,true,false,false,false,true,true,false]);
    assert.ok(r.entries.every(e=>e.sourceCorrect&&e.correct));
    for(const e of r.entries.slice(5,7)){
      assert.deepEqual([e.sheet.hits,e.decisions,e.reads,e.clicks],[2,0,0,1]);
    }
    assert.equal(r.entries.at(-1).choice.source,'agent');
  });
test('read-only inspection hides labels and cell values unless requested',async()=>{
  const a=paint(['2026-12-04','2026-01-07','2026-09-03','2026-07-01']);
  const {summary}=require('../inspect-sheet.cjs');
  const reader=createSheetReader({columns,recognize:()=>a.scan});
  const result=await reader.read(a.png);
  assert.deepEqual(summary(result),{rowCount:4,columns:[{name:'Value',type:'date'}]});
  assert.equal(summary(result,true).rows[2].values.Value,'2026-09-03');
  reader.close();
});
test('unapproved cells are never retained, even after a successful prior request with default settings',async()=>{
  const a=paint();let scans=0;
  const reader=createSheetReader({columns,recognize:()=>{scans++;return a.scan;}});
  (await reader.read(a.png)).accept();
  const next=await reader.read(a.png);
  assert.equal(next.stats.hits,0);assert.equal(scans,2);
});

function deferred(){
  let resolve;
  const promise=new Promise(done=>{resolve=done;});
  return {resolve,promise};
}
async function transfer(t){
  const x=attach(t,true);
  await x.teach();
  x.s.visit++;x.show(3);
  const next=paint(['3','1','2'],['SOLO','MUTE','ECHO']);
  x.state.source=next;x.state.scan=next.scan;
  return x;
}
test('new panel reads both images before either OCR resolves, without provisional grants', {timeout:9000},async t=>{
  const {s,state,request,pilot}=await transfer(t);
  const gates=[deferred(),deferred()],release=deferred();
  const n=s.grants;
  state.onScan=()=>{gates[0].resolve();return release.promise;};
  s.waitForOCR=()=>{gates[1].resolve();return release.promise;};
  const job=request();
  await Promise.all(gates.map(g=>g.promise));
  assert.equal(pilot.counts().reader.layouts,1);
  assert.equal(s.grants,n);assert.equal(state.decisions,0);assert.equal(s.clicks.length,3);
  release.resolve();
  const r=await job;
  assert.equal(r.status,'changed',JSON.stringify(r));assert.ok(r.watch.samples>=4);
  assert.ok(r.timing.waitMs>0&&r.timing.watchMs>=299);
  assert.ok(r.timing.layoutOverlapMs>0&&r.timing.layoutOverlapMs<=r.timing.speculativeMs);
  assert.ok(r.timing.overlapMs>0&&r.dispatch.committedMs>=r.timing.scanEndMs);
  assert.equal(s.grants,n+2);assert.equal(s.clicks.length,4);
  assert.equal(pilot.counts().reader.layouts,2);
  const again=await request();
  assert.equal(again.status,'already');assert.equal(again.timing.speculativeMs,0);
  assert.equal(again.watch.mode,'receipt');
});
for(const [name,edit] of [
  ['version',x=>x.state.version++],
  ['visit',x=>x.s.visit++],
  ['account',x=>x.s.account='another'],
  ['new destination pixels',x=>{x.s.png=require('./transfer-fixture.cjs').edit(x.s.png,14,34);x.s.epoch++;}],
  ['refused final grant',x=>{let i=0;x.s.onGrant=g=>{if(++i===2)g.allowed=false;};}],
  ['changed source after recognition',x=>{x.state.onApproval=x.change;}],
  ['wrong visible set',x=>{x.state.scan.lines.find(l=>l.text==='ECHO').text='MISSING';}]
])test('parallel OCR rejects '+name+' before a click',async t=>{
  const x=await transfer(t);
  x.s.waitForOCR=()=>edit(x);
  if(['changed source after recognition','wrong visible set'].includes(name)){
    edit(x);x.s.waitForOCR=undefined;
  }
  const r=await x.request();
  assert.equal(r.status,'handoff',JSON.stringify(r));
  assert.equal(r.dispatched,false);assert.equal(x.s.clicks.length,3);
  assert.equal(r.choice.accepted,false);
});
test('destination OCR still pending when the panel changes is cancelled and cannot teach a layout',async t=>{
  const {s,request,pilot}=await transfer(t);
  let cancelled=false;
  s.waitForOCR=({signal})=>new Promise(resolve=>{
    signal.addEventListener('abort',()=>{cancelled=true;resolve();},{once:true});
    s.epoch++;
  });
  const r=await request({timeoutMs:4000});
  assert.equal(r.status,'handoff',JSON.stringify(r));
  assert.equal(cancelled,true);assert.equal(pilot.counts().reader,undefined);
  assert.equal(s.clicks.length,3);
});
test('a late source reader cannot authorize after the shared dispatch deadline',async t=>{
  const {s,state,request}=await transfer(t);
  const release=deferred();
  state.onScan=()=>release.promise;
  const r=await request({dispatchWithinMs:140,timeoutMs:3000});
  assert.equal(r.reason,'dispatch-expired',JSON.stringify(r));
  assert.equal(r.status,'inspect');assert.equal(r.dispatched,false);
  release.resolve();
  await new Promise(done=>setTimeout(done,50));
  assert.equal(state.decisions,0);assert.equal(s.clicks.length,3);
  await assert.rejects(request(),/screen-rows-unavailable/);
});
test('a missing cell rejects the request even while the destination is being read',async t=>{
  const {state,request,s}=await transfer(t);
  state.scan.lines.pop();
  const r=await request();
  assert.equal(r.reason,'sheet-count',JSON.stringify(r));assert.equal(state.decisions,0);
  assert.equal(s.clicks.length,3);
});
test('parallel source and transfer checks use real Vision and verified Chromium input',
  {skip:process.platform!=='darwin'||!browser,timeout:60000},async()=>{
    const r=await require('../row-practice.cjs').practice({screen:true,parallelViews:true});
    assert.ok(r.entries.every(e=>e.correct&&e.sourceCorrect&&e.sheet.parallelViews));
    assert.equal(r.decisions,6);assert.equal(r.reads,8);assert.equal(r.approvals,8);
    for(const e of r.entries.slice(5,7)){
      assert.ok(e.timing.layoutOverlapMs>0&&e.timing.watchMs>=299);
      assert.equal(e.sheet.hits,2);assert.equal(e.clicks,1);
    }
  });
