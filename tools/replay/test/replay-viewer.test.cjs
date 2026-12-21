'use strict';
// Standalone, offline integration check:
// REPLAY_VIEWER=/absolute/path/to/viewer.html node --test test/replay-viewer.test.cjs
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {pathToFileURL}=require('node:url');
const source=process.env.REPLAY_VIEWER;
const events='#events button[data-event]';
const privateName='private-clip-'+randomUUID();
const seconds=8;

// A real, seekable VP8 file. One second of steady paint per segment and a
// small contrasting marker. The repeated portions exercise event indexing.
function makeVideo(file,early=false){
  const paint=['0xb41024','0xd8f39a','0x143682','0xb41024','0xd8f39a','0x143682','0xb41024','0xffd430'];
  if(early)paint.splice(5,3,'0xffd430',paint[0],paint[1]);
  const filters=paint.flatMap((color,i)=>{
    const time=":enable='between(n,"+(i*10)+","+(i*10+9)+")'";
    return ['drawbox=w=iw:h=ih:c='+color+':t=fill'+time,
      'drawbox=x='+(26+68*(i%3))+':y=24:w=32:h=26:c=black:t=fill'+time,
      'drawbox=x='+(30+68*(i%3))+':y=28:w=24:h=18:c=white:t=fill'+time];
  });
  execFileSync('ffmpeg',['-v','error','-nostdin','-f','lavfi','-i','color=black:s=320x180:r=10:d='+seconds,
    '-vf',filters.join(','),'-c:v','libvpx','-deadline','realtime','-threads','1','-g','10',
    '-b:v','450k','-pix_fmt','yuv420p','-an','-map_metadata','-1',file],{timeout:20000});
}

async function mode(page,state){
  await page.locator('body[data-mode="'+state+'"]').waitFor({state:'attached',timeout:35000});
}
async function cleared(page){
  await mode(page,'idle');
  await page.waitForFunction(sel=>document.querySelector('#seek').valueAsNumber===0&&
    !document.querySelector(sel),events);
  await emptyShots(page);
}
// Compare rendered thumbnails, not the code that assigned the state ids.
// Only digests and a blank-placeholder flag leave the isolated renderer.
async function shots(page){
  return page.evaluate(async()=>{
    const out={};
    for(const id of ['expected','actual']){
      const canvas=document.querySelector('#'+id+'Shot');
      const rect=canvas.getBoundingClientRect();
      const raw=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
      const colors=new Set();
      for(const rgb of new Uint32Array(raw.buffer)){
        colors.add(rgb);
        if(colors.size>2)break;
      }
      const digest=await crypto.subtle.digest('SHA-256',raw);
      out[id]={
        label:document.querySelector('#'+id).textContent,
        visible:rect.width>0&&rect.height>0,blank:colors.size<=2,
        hash:[...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,'0')).join('')
      };
    }
    return out;
  });
}
async function emptyShots(page){
  const {expected,actual}=await shots(page);
  assert.deepEqual([expected.label,actual.label],['—','—']);
  assert.ok(expected.blank&&actual.blank&&expected.hash===actual.hash,'old thumbnails must be cleared');
}
async function demoSequence(page,report){
  const rows=report.events;
  assert.deepEqual(rows.map(e=>e.id),[1,2,3,1,2,3,1,2,3,1,2,4,1,2,3]);
  // Commit the forecast one event before checking it. A later contradiction
  // must suppress further predictions for this pair, not rewrite history.
  for(let i=1;i<rows.length;i++)assert.equal(rows[i].expected,rows[i-1].next);
  for(const [i,expected,verdict,next,support] of [
    [9,3,'hit',1,2],[11,2,'hit',3,3],[12,3,'miss',null,0],[14,null,'none',null,3]
  ]){
    const e=rows[i-1];
    assert.deepEqual([e.expected,e.verdict,e.next,e.support],[expected,verdict,next,support]);
  }
  const current=()=>page.locator(events+'[aria-current=true]').getAttribute('data-event');
  assert.equal(await current(),'12');
  assert.deepEqual(report.branches,[{a:1,b:2,prior:3,actual:4,priorIndex:9,index:12,
    priorMs:rows[8].atMs,atMs:rows[11].atMs,repetitions:3}]);
  assert.match(await page.locator('#forkDetail').textContent(),/之前 3 次/);
  assert.equal(await page.locator('#branchActual').getAttribute('aria-current'),'true');
  const miss=await shots(page);
  assert.deepEqual([miss.expected.label,miss.actual.label],['03','04']);
  assert.ok(miss.expected.visible&&miss.actual.visible&&!miss.expected.blank&&!miss.actual.blank);
  assert.notEqual(miss.expected.hash,miss.actual.hash);
  async function jump(i){
    await page.locator(events+'[data-event="'+i+'"]').click();
    await mode(page,'done');
    assert.equal(await current(),String(i));
    assert.equal(await page.locator('#status').getAttribute('data-kind'),rows[i-1].verdict);
    assert.equal(Number(await page.locator('#seek').inputValue()),rows[i-1].atMs);
    return shots(page);
  }
  await page.locator('#branchPrior').click();
  await mode(page,'done');
  assert.equal(await current(),'9');
  assert.ok(await page.locator('#fork').isHidden());
  await page.locator('#branchNext').click();
  await mode(page,'done');
  assert.equal(await current(),'12');
  const hit=await jump(9);
  assert.equal(hit.expected.hash,hit.actual.hash);
  assert.equal(hit.actual.hash,miss.expected.hash,'12th forecast should show the earlier 03 example');
  const before=await jump(11);
  assert.ok(await page.locator('#fork').isHidden());
  assert.equal(await page.locator('#future').getAttribute('data-stop'),'false');
  assert.equal(before.actual.label,'02');
  assert.match(await page.locator('#future').textContent(),/03/);
  assert.deepEqual(await jump(12),miss);
  const conflicted=await jump(14);
  assert.match(await page.locator('#future').textContent(),/暂停预测/);
  assert.match(await page.locator('#forkTitle').textContent(),/这里走过两条路/);
  assert.equal(await page.locator('#future').getAttribute('data-stop'),'true');
  await page.locator('#branchActual').click();
  await mode(page,'done');
  assert.equal(await current(),'12');
  assert.equal(conflicted.actual.hash,before.actual.hash);
  assert.equal(conflicted.expected.blank,true);
  assert.doesNotMatch(await page.locator('#future').textContent(),/03/);
  assert.deepEqual(await jump(12),miss,'seeking must not retrain the observer');
}
async function layout(page){
  const screen=await page.evaluate(()=>{
    const controls=['#preview','#play','#scan','#reset','#download','#seek','#demo'];
    return {width:innerWidth,total:document.documentElement.scrollWidth,
      hidden:controls.filter(selector=>{
        const r=document.querySelector(selector).getBoundingClientRect();
        return !r.width||!r.height||r.left< -1||r.right>innerWidth+1;
      })};
  });
  assert.ok(screen.total<=screen.width+1,JSON.stringify(screen));
  assert.deepEqual(screen.hidden,[]);
}
async function exportReport(page,sourceType){
  const [download]=await Promise.all([page.waitForEvent('download'),page.locator('#download').click()]);
  assert.doesNotMatch(download.suggestedFilename(),new RegExp(privateName));
  const chunks=[];
  for await(const chunk of await download.createReadStream())chunks.push(chunk);
  const raw=Buffer.concat(chunks).toString('utf8');
  await download.delete();
  assert.ok(!raw.includes(privateName));
  assert.doesNotMatch(raw,/data:(?:image|video)\/|blob:|file:\/\/|iVBORw0KGgo|[A-Za-z0-9+/]{512,}/i);
  const result=JSON.parse(raw,(key,value)=>{
    assert.doesNotMatch(key,/^(?:file_?name|path|url|pixels?|rgb|rgba|png|image|thumbnail|model|model_?id|weights|frameData|base64)$/i);
    if(Array.isArray(value)&&value.length>256)assert.ok(!value.every(Number.isFinite),'raw numeric buffer');
    return value;
  });
  assert.equal(result.source,sourceType);
  assert.ok(Array.isArray(result.events)&&result.events.length>0);
  let prior=-1;
  for(const row of result.events){
    for(const key of ['atMs','id','expected','verdict','next'])assert.ok(Object.hasOwn(row,key),key);
    assert.ok(Number.isFinite(row.atMs)&&row.atMs>=0&&row.atMs>=prior);
    if(sourceType==='file')assert.ok(row.atMs<=seconds*1000);
    prior=row.atMs;
  }
  return result;
}

// Inspect the displayed canvas only, never the player's decoded-frame cache.
async function swatch(page){
  return page.locator('#preview').evaluate(canvas=>{
    const small=document.createElement('canvas');
    small.width=16;small.height=9;
    const ctx=small.getContext('2d');
    ctx.drawImage(canvas,0,0,16,9);
    return Array.from(ctx.getImageData(8,4,1,1).data).slice(0,3);
  });
}
async function open(t,browser,url,viewport){
  const context=await browser.newContext({viewport,deviceScaleFactor:1,offline:true,
    acceptDownloads:true,serviceWorkers:'block'});
  const unwanted=[],errors=[];
  const permitted=u=>u===url||/^(?:data:|blob:|about:blank$)/.test(u);
  context.on('request',req=>{if(!permitted(req.url()))unwanted.push(req.resourceType());});
  await context.route('**/*',route=>permitted(route.request().url())?route.continue():route.abort());
  await context.routeWebSocket('**/*',socket=>{unwanted.push('websocket');socket.close();});
  const page=await context.newPage();
  context.on('page',()=>unwanted.push('popup'));
  page.on('pageerror',error=>errors.push(error.message));
  page.setDefaultTimeout(12000);
  t.after(async()=>{
    await context.close();
    assert.deepEqual(errors,[],'unexpected script errors');
    assert.deepEqual(unwanted,[],'unexpected external, file or socket requests');
  });
  await page.goto(url,{waitUntil:'domcontentloaded'});
  await mode(page,'done');
  await layout(page);
  assert.ok(await page.locator(events).count()>0);
  return page;
}

test('standalone replay viewer runs offline with a real local video',{skip:!source,timeout:170000},async t=>{
  const {chromium}=require('playwright');
  const viewer=path.resolve(source);
  assert.ok(fs.statSync(viewer).isFile());
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rl-replay-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const clip=path.join(dir,privateName+'.webm');
  makeVideo(clip);
  const browser=await chromium.launch({headless:true,args:['--disable-gpu','--disable-background-networking',
    '--disable-sync','--host-resolver-rules=MAP * ~NOTFOUND']});
  t.after(()=>browser.close());
  const url=pathToFileURL(viewer).href;
  await t.test('an early divergence is visible before there have been enough visits for a forecast',async child=>{
    const page=await open(child,browser,url,{width:390,height:840});
    const early=path.join(dir,'early.webm');
    makeVideo(early,true);
    await page.locator('#file').setInputFiles(early);
    await cleared(page);
    assert.ok(await page.locator('#fork').isHidden());
    assert.ok(await page.locator('#branchNext').isDisabled());
    await page.locator('#scan').click();
    await mode(page,'done');
    const report=await exportReport(page,'file');
    assert.deepEqual(report.events.map(e=>e.id),[1,2,3,1,2,4,1,2]);
    assert.equal(report.totals.misses,0);
    assert.equal(report.branches.length,1);
    assert.equal(report.branches[0].repetitions,1);
    assert.ok(await page.locator('#miss').isDisabled());
    assert.match(await page.locator('#future').textContent(),/暂停预测/);
    await page.locator('#branchNext').click();
    await mode(page,'done');
    assert.equal(await page.locator('#seek').inputValue(),String(report.events[5].atMs));
    await layout(page);
    await page.locator('#branchPrior').click();
    await mode(page,'done');
    assert.equal(await page.locator('#seek').inputValue(),String(report.events[2].atMs));
    assert.ok(await page.locator('#fork').isHidden());
    await page.locator('#reset').click();
    await cleared(page);
    assert.ok(await page.locator('#branchNext').isDisabled());
  });
  await t.test('desktop playback, local decode, stable events, seek and private export',async child=>{
    const page=await open(child,browser,url,{width:1440,height:960});
    const builtin=await exportReport(page,'demo');
    const {stable,moving,uncertain}=builtin.sampleCounts;
    assert.equal(stable+moving+uncertain,builtin.totals.frames);
    assert.ok(stable>0&&moving>0);
    assert.equal(builtin.totals.frames,300);
    assert.equal(builtin.totals.edges,14);
    assert.equal(builtin.totals.misses,1);
    assert.equal(builtin.totals.hits,3);
    await demoSequence(page,builtin);
    await page.locator('input#file[type=file]').setInputFiles(clip);
    await cleared(page);
    await page.locator('#play').click();
    await mode(page,'running');
    await page.waitForFunction(()=>document.querySelector('#seek').valueAsNumber>=200);
    await page.locator('#play').click();
    await mode(page,'paused');
    const paused=await page.locator('#seek').inputValue();
    assert.ok(Number(paused)>0&&Number(paused)<seconds*1000);
    // Wait across two 10 Hz sample intervals to ensure pause is persistent.
    await page.waitForTimeout(260);
    assert.equal(await page.locator('#seek').inputValue(),paused);
    await page.locator('#reset').click();
    await cleared(page);
    await page.locator('#scan').click();
    await mode(page,'done');
    const local=await exportReport(page,'file');
    assert.notDeepEqual(local.events,builtin.events);
    assert.ok(local.events.length>=3,'distinct stable color holds');
    const buttons=page.locator(events),count=await buttons.count();
    assert.equal(count,local.events.length);
    const times=[],swatches=[];
    for(let i=0;i<count;i++){
      await buttons.nth(i).click();
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      times.push(Number(await page.locator('#seek').inputValue()));
      swatches.push(await swatch(page));
    }
    times.sort((a,b)=>a-b);
    for(const [i,e] of local.events.entries())
      assert.ok(Math.abs(times[i]-e.atMs)<=100,'seek differs from the exported event by more than one sample');
    assert.ok(swatches.some(([r,g,b])=>r>g+60&&r>b+60),'decoded red hold');
    assert.ok(swatches.some(([r,g,b])=>b>r+60&&b>g+40),'decoded blue hold');
    await layout(page);
    await page.locator('#demo').click();
    await cleared(page);
    await page.locator('#scan').click();
    await mode(page,'done');
    const again=await exportReport(page,'demo');
    assert.deepEqual(again.events.map(e=>[e.atMs,e.id]),builtin.events.map(e=>[e.atMs,e.id]));
  });
  await t.test('320px layout, fresh source and reset',async child=>{
    const page=await open(child,browser,url,{width:320,height:740});
    await page.locator('#file').setInputFiles(clip);
    await cleared(page);
    await layout(page);
    await page.locator('#scan').click();
    await mode(page,'done');
    await layout(page);
    assert.ok(await page.locator(events).count()>0);
    await page.locator('#reset').click();
    await cleared(page);
    await page.locator('#file').setInputFiles({name:privateName+'.webm',mimeType:'video/webm',
      buffer:Buffer.from('invalid movie data')});
    await mode(page,'error');
    await emptyShots(page);
    assert.ok(await page.locator('#notice').isVisible());
    assert.ok(await page.locator('#download').isDisabled());
    assert.equal(await page.locator(events).count(),0);
    await page.locator('#demo').click();
    await cleared(page);
    await page.locator('#scan').click();
    await mode(page,'done');
    assert.equal(await page.locator(events).count(),15);
    await layout(page);
  });
});
