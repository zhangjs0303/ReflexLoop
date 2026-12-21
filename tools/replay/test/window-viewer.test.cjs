'use strict';
// Real, locally drawn video frames. The window picker is replaced before
// any page code runs. No display, microphone or camera is ever requested.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {randomUUID}=require('node:crypto');
let chromium;
try{({chromium}=require('playwright'));}
catch(e){if(process.env.REPLAY_VIEWER||e.code!=='MODULE_NOT_FOUND')throw e;}
const url=pathToFileURL(path.join(__dirname,'..','ReflexLoop-Watch.html')).href;
const privateTitle='private-window-'+randomUUID();

function install(title){
  const fixture={scenario:'window',tracks:[],calls:[],release:null,painted:0,run:null,bindings:0};
  // An end-state check alone would miss a brief flash before rejection.
  const media=HTMLMediaElement.prototype;
  const src=Object.getOwnPropertyDescriptor(media,'srcObject');
  Object.defineProperty(media,'srcObject',{...src,set(value){
    if(value)fixture.bindings++;
    src.set.call(this,value);
  }});
  function open(options){
    fixture.calls.push(options);
    const mode=fixture.scenario;
    if(mode==='reject'||mode==='cancel')
      return Promise.reject(new DOMException(title,mode==='reject'?'NotAllowedError':'AbortError'));
    const source=document.createElement('canvas');
    source.width=960;source.height=540;
    const g=source.getContext('2d',{alpha:false});
    const colors=['#ce1744','#1875d4','#d78022','#39b693'];
    const order=[0,1,2,0,1,2,0,1,2,0,1,3];
    let start=null;
    fixture.run=()=>{start=performance.now();};
    function paint(){
      const i=start===null?0:Math.min(order.length-1,Math.floor((performance.now()-start)/920));
      g.fillStyle=colors[order[i]];g.fillRect(0,0,960,540);
      fixture.painted++;
    }
    paint();
    const stream=source.captureStream(20);
    const [track]=stream.getVideoTracks();
    fixture.tracks.push(track);
    const settings=track.getSettings.bind(track);
    Object.defineProperties(track,{
      label:{value:title},
      getSettings:{value:()=>({...settings(),displaySurface:mode==='monitor'?'monitor':'window',deviceId:title})}
    });
    const timer=setInterval(()=>{
      if(track.readyState==='ended')clearInterval(timer);
      else paint();
    },30);
    if(mode==='late')return new Promise(resolve=>{fixture.release=()=>resolve(stream);});
    return Promise.resolve(stream);
  }
  // Fail closed even on Chromium builds without an existing mediaDevices.
  Object.defineProperty(navigator,'mediaDevices',{value:Object.freeze({getDisplayMedia:open})});
  fixture.open=open;
  window.__drawnWindow=fixture;
}

const mode=(page,state)=>page.locator('body[data-mode="'+state+'"]').waitFor({state:'attached'});
const metric=async(page,name)=>Number((await page.locator('#'+name).textContent()).trim());
async function connect(page,scenario){
  assert.equal(await page.evaluate(s=>{
    const f=window.__drawnWindow;
    if(!f||navigator.mediaDevices?.getDisplayMedia!==f.open)return false;
    f.scenario=s;
    return true;
  },scenario),true,'never click without an installed replacement');
  await page.click('#connect');
  const calls=await page.evaluate(()=>window.__drawnWindow.calls);
  assert.equal(calls.length,1);
  assert.equal(calls[0].audio,false);
  assert.ok(calls[0].video);
}
async function layout(page){
  const result=await page.evaluate(()=>{
    const overflow=[...document.querySelectorAll('button,#preview')].some(e=>{
      const r=e.getBoundingClientRect();
      return r.width&&(r.left< -1||r.right>innerWidth+1);
    });
    return {width:innerWidth,page:document.documentElement.scrollWidth,overflow};
  });
  assert.ok(!result.overflow&&result.page<=result.width+1,JSON.stringify(result));
}
// Sample the visible canvas, outside borders, labels or drag handles.
function displayed(){
  const c=document.querySelector('#preview'),g=c.getContext('2d');
  const [r,gc,b]=g.getImageData(c.width>>2,c.height>>2,1,1).data;
  return [[206,23,68],[24,117,212],[215,128,34],[57,182,147]].some(
    ([red,green,blue])=>Math.max(Math.abs(red-r),Math.abs(green-gc),Math.abs(blue-b))<12);
}
async function released(page,tracks=1){
  await mode(page,'stopped');
  await page.waitForFunction(()=>window.__drawnWindow.tracks.every(t=>t.readyState==='ended'));
  assert.equal(await page.evaluate(()=>window.__drawnWindow.tracks.length),tracks);
  assert.equal(await page.evaluate(displayed),false);
  assert.ok(!(await page.locator('body').innerText()).includes(privateTitle));
  await layout(page);
}
async function exported(page){
  const [download]=await Promise.all([page.waitForEvent('download'),page.click('#download')]);
  const parts=[];
  for await(const part of await download.createReadStream())parts.push(part);
  const text=Buffer.concat(parts).toString('utf8');
  assert.ok(!download.suggestedFilename().includes(privateTitle)&&!text.includes(privateTitle));
  await download.delete();
  assert.doesNotMatch(text,/data:(?:image|video)\/|blob:|file:\/\/|iVBORw0KGgo|[A-Za-z0-9+/]{512,}/i);
  const report=JSON.parse(text,(key,value)=>{
    assert.doesNotMatch(key,/^(?:file_?name|title|windowTitle|deviceId|trackId|path|url|pixels?|rgb|rgba|png|image|thumbnail|base64|frameData)$/i);
    if(Array.isArray(value)&&value.length>256)assert.ok(!value.every(Number.isFinite),'numeric raster');
    return value;
  });
  assert.equal(report.schema,'reflexloop-watch-v1');
  assert.equal(report.source,'window');
  return report;
}

test('live viewer accepts only a chosen window, samples new frames, and closes without saving images',
  {skip:!chromium,timeout:100000},async t=>{
    const browser=await chromium.launch({headless:true,args:['--disable-gpu','--disable-background-networking',
      '--disable-sync','--host-resolver-rules=MAP * ~NOTFOUND']});
    t.after(()=>browser.close());
    const context=await browser.newContext({offline:true,serviceWorkers:'block',acceptDownloads:true,
      viewport:{width:320,height:820}});
    const errors=[];
    await context.addInitScript(install,privateTitle);
    await context.route('**/*',route=>{
      if(route.request().url()===url)return route.continue();
      errors.push('unexpected network or file request');return route.abort();
    });
    await context.routeWebSocket('**/*',socket=>{errors.push('unexpected socket');socket.close();});
    const page=await context.newPage();
    context.on('page',()=>errors.push('unexpected popup'));
    page.on('pageerror',err=>errors.push(err.message));
    page.setDefaultTimeout(16000);
    async function fresh(){
      await page.goto(url);
      await mode(page,'idle');
      assert.equal(await page.evaluate(()=>window.__drawnWindow.calls.length),0);
      await layout(page);
    }
    for(const scenario of ['reject','cancel','monitor','late']){
      await fresh();
      await connect(page,scenario);
      if(scenario==='late'){
        await mode(page,'asking');
        await page.click('#stop');
        await mode(page,'stopped');
        await page.evaluate(()=>window.__drawnWindow.release());
      }
      await released(page,['reject','cancel'].includes(scenario)?0:1);
      assert.equal(await page.evaluate(()=>window.__drawnWindow.bindings),0);
      assert.equal(await metric(page,'samples'),0);
      assert.ok(await page.locator('#download').isDisabled());
    }
    await fresh();
    await connect(page,'window');
    await mode(page,'preview');
    await page.waitForFunction(displayed);
    await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide')));
    await released(page);

    await fresh();
    await connect(page,'window');
    await mode(page,'preview');
    await page.waitForFunction(displayed);
    await layout(page);
    assert.equal(await metric(page,'samples'),0);
    const preview=page.locator('#preview');
    await preview.scrollIntoViewIfNeeded();
    const r=await preview.boundingBox();
    await page.mouse.move(r.x+3,r.y+3);await page.mouse.down();
    await page.mouse.move(r.x+r.width*.5,r.y+r.height*.5,{steps:6});await page.mouse.up();
    assert.match(await page.locator('#region').textContent(),/已框选.*2[23456]%/);
    await page.click('#start');
    await mode(page,'live');
    await page.evaluate(()=>window.__drawnWindow.run());
    await page.waitForFunction(()=>Number(document.getElementById('eventsCount').textContent)>=12);
    await layout(page);
    await page.click('#stop');
    await released(page);
    const count=await metric(page,'samples');
    assert.ok(count>=48&&count<=await page.evaluate(()=>window.__drawnWindow.painted));
    const result=await exported(page);
    assert.equal(result.sampleCount,count);
    assert.deepEqual(result.events.map(e=>e.id),[1,2,3,1,2,3,1,2,3,1,2,4]);
    assert.ok(result.alerts.length>0);
    assert.equal(result.alerts.length,await metric(page,'alertCount'));
    await page.waitForTimeout(300);
    assert.equal(await metric(page,'samples'),count);
    assert.equal(await page.evaluate(displayed),false);
    await page.click('#clear');
    await mode(page,'idle');
    for(const name of ['samples','eventsCount','alertCount'])assert.equal(await metric(page,name),0);
    assert.ok(await page.locator('#download').isDisabled());
    await context.close();assert.deepEqual(errors,[]);
  });
