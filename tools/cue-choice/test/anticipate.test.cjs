'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {createAnticipatingMacTargets}=require('../mac.cjs');
const {rgbPlane,encodePlane}=require('../sdk.cjs');
const onlyMac={skip:process.platform!=='darwin',timeout:90000};
const width=640,height=344;
const grant=()=>[24,192].map(y=>({x:40,y,width:560,height:128}));
function sample(name){
  const text=fs.readFileSync(path.join(__dirname,'..','samples',name+'.html'),'utf8');
  return Buffer.from(text.match(/data:image\/png;base64,([A-Za-z0-9+/=]+)/)[1],'base64');
}
function capture(png){
  const plane=rgbPlane(png),rgba=new Uint8Array(128*72*4);
  for(let y=0;y<72;y++)for(let x=0;x<128;x++){
    const i=4*(y*128+x),j=3*(Math.floor((y+.5)*height/72)*width+Math.floor((x+.5)*width/128));
    rgba.set(plane.pixels.subarray(j,j+3),i);rgba[i+3]=255;
  }
  return {rgba,png};
}
const A=capture(sample('chinese')),B=capture(sample('swapped')),C=capture(sample('demo'));
function offGridChange(view){
  const plane=rgbPlane(view.png);
  plane.pixels[0]^=1;
  const changed=capture(encodePlane(plane).png);
  assert.deepEqual(changed.rgba,view.rgba);
  assert.ok(!changed.png.equals(view.png));
  return changed;
}
function source(t,regions=grant){
  const agent=createAnticipatingMacTargets({regions,ttlMs:25000});
  t.after(agent.close);
  let version=0;
  function frame(view){
    return agent.observe({...view,atMs:version*100,version:++version});
  }
  function visit(view){
    frame(view);frame(view);frame(view);return frame(view);
  }
  async function warm(){
    for(const v of [A,B,C,A,B,C,A])assert.equal(visit(v).scheduled,false);
    const forecast=visit(B);
    assert.equal(forecast.next,3);
    assert.ok(forecast.scheduled);
    // Wait in this fixture to deterministically test the work-ready case.
    // Production observation and target reads never wait for this worker.
    const until=Date.now()+20000;
    while(agent.stats().preparation.busy&&Date.now()<until)await delay(10);
    assert.equal(agent.stats().preparation.ready,1,JSON.stringify(agent.stats()));
  }
  const read=(view=C)=>agent.readTargets({png:view.png,width,height,version});
  const isPaused=view=>agent.pauseLocal({png:view.png,version});
  return {...agent,frame,visit,warm,read,isPaused};
}

test('Mac pre-read uses real Vision once, keeps labels private and still asks twice for current regions',
  onlyMac,async t=>{
    let grants=0;
    const s=source(t,()=>{grants++;return grant();});
    await s.warm();
    assert.equal(grants,0);
    const ninth=s.visit(C);
    assert.equal(ninth.available,true);
    assert.doesNotMatch(JSON.stringify(ninth),/ORANGE|GREEN|lines|png|prepared/);
    assert.equal(s.stats().background.completed,1);
    assert.equal(s.stats().consumed,0);
    const rows=await s.read();
    assert.deepEqual(rows.map(x=>x.text),['ORANGE','GREEN']);
    assert.deepEqual(await s.read(),rows);
    assert.equal(grants,2);
    assert.equal(s.stats().foreground.completed,0);
    assert.equal(s.stats().consumed,1);
    assert.equal(s.stats().foreground.cacheHits,1);
    await assert.rejects(s.read());
  });
test('one changed pixel outside the thumbnail invalidates a correct visual forecast and forces a fresh read',
  onlyMac,async t=>{
    const altered=offGridChange(C);
    const s=source(t);await s.warm();
    const view=s.visit(altered);
    assert.equal(view.event.verdict,'hit');
    assert.equal(view.available,false);
    assert.ok(view.detailConflict&&view.detailPaused&&view.pausedLocal&&s.isPaused(altered));
    assert.equal(s.stats().detailConflicts,1);
    assert.deepEqual((await s.read(altered)).map(r=>r.text),['ORANGE','GREEN']);
    assert.equal(s.stats().consumed,0);
    assert.equal(s.stats().foreground.completed,1);
  });
test('a silent edit quarantines its identity and two subsequent views, but not a clean third',
  onlyMac,async t=>{
    const s=source(t),alt=offGridChange(C);
    s.visit(A);
    assert.equal(s.visit(C).pausedLocal,false);
    const changed=s.frame(alt);
    assert.equal(changed.event,null);
    assert.ok(changed.detailConflict&&changed.detailPaused&&changed.pausedLocal&&s.isPaused(alt));
    assert.ok(s.frame(C).detailConflict&&s.isPaused(C));
    const other=capture(encodePlane({width,height,pixels:Buffer.alloc(width*height*3,12)}).png);
    for(const clean of [other,B]){
      const row=s.visit(clean);
      assert.ok(!row.detailConflict&&row.detailPaused&&row.pausedLocal&&s.isPaused(clean));
    }
    const ok=s.visit(A);
    assert.ok(!ok.detailPaused&&!ok.pausedLocal&&!s.isPaused(A));
    assert.equal(s.stats().detailConflicts,1);
    s.gap();
    assert.equal(s.visit(A).detailPaused,false);
    assert.ok(s.visit(C).detailConflict&&s.isPaused(C));
    s.gap();
    const clean=s.visit(other);
    assert.equal(clean.detailPaused,false);
    assert.equal(clean.pausedLocal,true,'the original first-view guard still applies');
    assert.equal(s.visit(B).pausedLocal,false);
    assert.equal(s.stats().detailConflicts,1);
  });
test('a forecast for a known ambiguous identity is withdrawn before OCR even if it later reverts',
  onlyMac,async t=>{
    const s=source(t),alt=offGridChange(C);
    for(const view of [A,B,C])s.visit(view);
    assert.ok(s.frame(alt).detailConflict);
    for(const view of [A,B,C,A])s.visit(view);
    const forecast=s.visit(B);
    assert.ok(forecast.detailPaused&&!forecast.scheduled);
    assert.equal(forecast.next,3);
    assert.equal(s.stats().withdrawn,1);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(s.stats().preparation.busy,false);
    assert.equal(s.stats().preparation.ready,0);
    assert.equal(s.stats().background.completed,0);
    const again=s.visit(C);
    assert.equal(again.event.verdict,'hit');
    assert.equal(s.stats().preparation.used,0,'no stale forecast even after the original bytes return');
    assert.ok(again.detailConflict&&again.pausedLocal&&!again.available&&s.isPaused(C));
    assert.deepEqual((await s.read()).map(r=>r.text),['ORANGE','GREEN']);
    assert.equal(s.stats().consumed,0);
    assert.equal(s.stats().foreground.completed,1);
  });
test('a silent change in the cue retires an already prepared clean target without delivering it',
  onlyMac,async t=>{
    const s=source(t);
    await s.warm();
    const held=s.frame(offGridChange(B));
    assert.equal(held.event,null);
    assert.ok(held.detailConflict&&held.detailPaused);
    assert.equal(s.stats().withdrawn,1);
    const next=s.visit(C);
    assert.ok(next.pausedLocal&&!next.available);
    assert.equal(next.event.verdict,'hit');
    assert.equal(s.stats().consumed,0);
    assert.equal(s.stats().preparation.used,0);
  });
test('current authorization may refuse the prepared observation, and a gap invalidates the revision',
  onlyMac,async t=>{
    const s=source(t,()=>[]);
    await s.warm();assert.ok(s.visit(C).available);
    await assert.rejects(s.read());
    assert.equal(s.stats().consumed,0);
    s.gap();await assert.rejects(s.read());
    assert.equal(s.stats().preparation.bytes,0);
  });
test('the same prelude can warn before any forecast and no stale frame can re-enter',onlyMac,async t=>{
  const s=source(t);
  s.frame(A);await assert.rejects(s.read(A));
  for(const v of [A,B,C,A,B])s.visit(v);
  const other=capture(encodePlane({width,height,pixels:Buffer.alloc(width*height*3,12)}).png);
  const change=s.visit(other);
  assert.equal(change.conflict.actual,4);assert.equal(change.event.verdict,'none');
  assert.equal(change.pausedLocal,true);
  s.visit(A);const warned=s.visit(B);
  assert.equal(warned.pausedLocal,true);
  assert.deepEqual(warned.knownBranch,change.conflict);assert.equal(warned.scheduled,false);
  await assert.rejects(s.read(C));
  await assert.rejects(s.read(B));
  assert.equal(s.stats().background.completed,0);
  assert.throws(()=>s.observe({...C,atMs:10000,version:1}));
  assert.equal(s.stats().closed,true);
});

test('multiple samples can confirm one owner epoch, but changing its bytes retires the stream',
  onlyMac,async t=>{
    const s=source(t);
    const at=(v,atMs,version)=>s.observe({...v,atMs,version});
    for(const ms of [0,100,200,300])at(A,ms,1);
    assert.equal(s.pauseLocal({version:1,png:A.png}),true);
    for(const ms of [400,500,600,700])at(C,ms,2);
    assert.equal(s.pauseLocal({version:2,png:C.png}),false);
    assert.throws(()=>at(B,800,2));
    assert.equal(s.stats().closed,true);
  });

let chromium;
try{({chromium}=require('playwright'));}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}
test('a previously seen page prepares real OCR before navigation, then a normal guarded choice clicks exactly once',
  {skip:onlyMac.skip||!chromium,timeout:90000},async t=>{
    const {createCuePageRouter}=require('../page.cjs');
    const browser=await chromium.launch({headless:true,args:['--disable-gpu','--disable-background-networking']});
    t.after(()=>browser.close());
    const page=await browser.newPage({viewport:{width,height},deviceScaleFactor:1,offline:true,serviceWorkers:'block'});
    await page.route('**/*',r=>r.abort());
    await page.setContent('<!doctype html><style>body{margin:0;background:white}button{position:absolute;'+
      'border:0;padding:0;left:40px;width:560px;height:128px;background:#efefef;'+
      'font:bold 64px/128px Arial,sans-serif;color:black}button:disabled{background:#98ff33}</style>');
    await page.evaluate(()=>{
      window.render=scene=>{
        document.body.innerHTML=scene==='start'?'<h1>START</h1>':
          scene==='cue'?'<button style="top:24px">LEMON</button>':
          '<button style="top:24px">ORANGE</button><button style="top:192px">LEMON</button>';
      };
      window.actual=[];
      document.addEventListener('click',e=>{
        window.actual.push([e.isTrusted,e.target.textContent]);e.target.disabled=true;
      });
    });
    let grants=0,version=0,atMs=0;
    const s=source(t,()=>{grants++;return grant();});
    async function enter(scene){
      await page.evaluate(name=>window.render(name),scene);
      version++;
      const png=await page.screenshot({type:'png',scale:'css'});
      let reading;
      // Four observations of the frozen fixture on a synthetic frame clock.
      for(let i=0;i<4;i++,atMs+=100)reading=s.observe({png,atMs,version});
      return reading;
    }
    for(const scene of ['start','cue','list','start','cue','list','start'])await enter(scene);
    const pre=await enter('cue');
    assert.ok(pre.scheduled);
    const until=Date.now()+20000;
    while(s.stats().preparation.busy&&Date.now()<until)await delay(10);
    assert.equal(s.stats().background.completed,1);
    assert.equal(grants,0);
    const router=createCuePageRouter({
      page,context:'isolated-preview',reversibleSurface:true,authority:()=> 'offline',
      epoch:async()=>version+await page.evaluate(()=>window.actual.length),
      async awaitChoice(){assert.ok((await enter('list')).available);},
      pauseLocal:s.pauseLocal,readTargets:s.readTargets,
      permit:({action})=>grant().some(r=>action.x===320&&action.y===r.y+64),
      decide(){assert.equal(grants,0);return {op:'select',text:'LEMON'};},
      async checkOutcome(){return await page.evaluate(()=>window.actual.length===1&&
        window.actual[0][0]&&window.actual[0][1]==='LEMON'&&document.querySelector('button:disabled').textContent==='LEMON');}
    });
    try{
      const result=await router.run({scope:'example',goal:'Choose the earlier label',timeoutMs:30000});
      assert.equal(result.status,'selected',JSON.stringify(result));
      assert.equal(result.pausedLocal,false);
      assert.equal(grants,2);
      assert.deepEqual(await page.evaluate(()=>window.actual),[[true,'LEMON']]);
      assert.equal(s.stats().consumed,1);
      assert.equal(s.stats().foreground.completed,0);
    }finally{router.close();}
  });

test('the settlement receipt hits the same ID but the real Mac router veto changes on the fourth visit',
  {skip:onlyMac.skip||!chromium,timeout:60000},async t=>{
    const browser=await chromium.launch({headless:true,args:['--disable-gpu','--disable-background-networking']});
    t.after(()=>browser.close());
    const page=await browser.newPage({offline:true,serviceWorkers:'block'});
    await page.route('**/*',r=>r.abort());
    await page.setContent('<canvas width="960" height="540"></canvas>');
    await page.addScriptTag({content:fs.readFileSync(require.resolve('../../replay/detail-demo.cjs'),'utf8')});
    const reader=createAnticipatingMacTargets({regions(){throw Error('no input permission');}});
    t.after(reader.close);
    const log=[];
    // Isolate the decision at a stable sample. No seeking to future images,
    // labels or reference crops. Synthetic time excludes the animated cuts.
    for(let visit=0;visit<15;visit++){
      const encoded=await page.evaluate(ms=>{
        const canvas=document.querySelector('canvas');
        drawDetailDemo(canvas.getContext('2d',{alpha:false}),ms);
        return canvas.toDataURL('image/png').split(',')[1];
      },visit*2000+600);
      const png=Buffer.from(encoded,'base64'),version=visit+1;
      let row;
      for(let j=0;j<4;j++)row=reader.observe({png,version,atMs:visit*400+j*100});
      const veto=reader.pauseLocal({png,version});
      assert.equal(veto,row.pausedLocal);
      log.push([row.id,row.event.verdict,row.detailConflict,row.detailPaused,veto,row.conflict?.actual]);
    }
    assert.deepEqual(log[8],[3,'hit',false,false,false,undefined]);
    assert.deepEqual(log[11],[3,'hit',true,true,true,undefined]);
    assert.deepEqual(log.slice(12,14).map(r=>r.slice(2,5)),[[false,true,true],[false,true,true]]);
    assert.deepEqual(log[14],[4,'miss',false,false,true,4]);
    assert.equal(reader.stats().detailConflicts,1);
    assert.equal(reader.stats().consumed,0);
  });
