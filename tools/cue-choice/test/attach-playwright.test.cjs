'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {attachSwitchPanel}=require('../playwright/index.cjs');
const {rgbPlane}=require('../sdk.cjs');
let chromium;
try{({chromium}=require('playwright'));}catch(e){if(process.env.REPLAY_VIEWER||e.code!=='MODULE_NOT_FOUND')throw e;}
const offline={skip:!chromium,timeout:30000};
// No fixture API, page-specific authorization callback or DOM state reader.
// The local reader below is a test double with a known palette.
async function build(t,kind='painted',returnLease){
  const browser=await chromium.launch({headless:true,args:['--disable-gpu','--disable-background-networking']});
  t.after(()=>browser.close());
  const page=await browser.newPage({offline:true,viewport:{width:820,height:510},deviceScaleFactor:1});
  await page.route('**/*',route=>route.abort());
  const state={epoch:'sandbox-one',visit:0,revision:0,labels:['Trim','Bass','Gain'],reads:0};
  await page.setContent(`<!doctype html><meta charset="utf-8">
    <style>
    body{font:700 36px/46px Arial;margin:0;background:#f8f8f5}
    #rack{padding:48px 40px}section{height:120px;display:flex;align-items:center;gap:24px}
    input,button{appearance:none;margin:0;padding:0;border:none;outline:0;width:48px;height:48px;
       background:linear-gradient(#868686,#868686) no-repeat center/24px 24px #151719}
    button.lit,input:checked{background-image:linear-gradient(#c1fa31,#c1fa31)}
    span,label{width:128px} i{display:block;height:24px;width:360px;background:#333}
    .new section{flex-direction:row-reverse}.new i{display:none}
    </style><main id="rack"></main>`);
  await page.evaluate(()=>{window.events=[];document.addEventListener('click',e=>{
    if(e.target.matches('button,input')){
      window.events.push([e.target.id,e.isTrusted]);
      if(e.target.matches('button'))e.target.classList.toggle('lit');
    }
  });});
  async function draw(){
    await page.evaluate(({kind,labels,visit})=>{
      const root=document.getElementById('rack');
      root.replaceChildren();root.className=visit?'new':'';
      labels.forEach((name,i)=>{
        const s=document.createElement('section');
        const a=document.createElement(kind==='painted'?'button':'input');
        a.type=kind==='painted'?'button':'checkbox';a.id='c'+i;
        const l=document.createElement(kind==='painted'?'span':'label');
        l.innerText=name;l.id='l'+i;
        if(kind==='painted')a.setAttribute('aria-labelledby',l.id);else l.htmlFor=a.id;
        s.append(a,l,document.createElement('i'));root.append(s);
      });
    },{kind,labels:state.labels,visit:state.visit});
  }
  await draw();
  async function readState({png,text}){
    state.reads++;
    const a=rgbPlane(png),i=state.labels.indexOf(text);
    // Only the fake reader uses known palette and first-panel geometry.
    const on=a.pixels[3*((108+120*i)*820+64)+1]>200;
    if(state.onRead)await state.onRead();
    return {op:'observed',text,on};
  }
  const config={page,kind,rootId:'rack',scope:()=>state,readState,returnLease,
    exclusiveReversible:true,sameMarkFamily:true,learnFromPeers:true};
  const pilot=await attachSwitchPanel(config);
  const run=(text,on=true)=>pilot.run({text,on,allowLocal:true});
  const events=()=>page.evaluate(()=>window.events);
  const go=async()=>{state.visit++;state.labels=['Clap','Drop','Echo'];await draw();};
  return {config,state,go,page,pilot,run,events,draw};
}
for(const kind of ['painted','checkbox'])test('scoped Playwright '+kind+' changes panel without teaching again',offline,async t=>{
  const {run,pilot,go,events,state}=await build(t,kind);
  try{
    for(const [name,stage] of [['Trim','observed'],['Bass','shadow'],['Gain','active']]){
      const r=await run(name);
      assert.equal(r.stage,stage,JSON.stringify(r));
    }
    await go();
    const r=await run('Drop');
    assert.equal(r.status,'changed',JSON.stringify(r));
    assert.equal(r.route,'local');
    assert.equal((await run('Drop')).status,'already');
    assert.deepEqual(await events(),[['c0',true],['c1',true],['c2',true],['c1',true]]);
    assert.equal(state.reads,6);
  }finally{await pilot.close();}
});
test('a visually identical replacement while waiting on the observer stops input',offline,async t=>{
  const {run,pilot,page,state,events}=await build(t);
  const a=await page.screenshot();
  state.onRead=()=>page.evaluate(()=>{const el=document.getElementById('c0');el.replaceWith(el.cloneNode(true));});
  const r=await run('Trim');
  assert.equal(r.status,'handoff',JSON.stringify(r));
  assert.deepEqual(await page.screenshot(),a);assert.equal(state.reads,1);
  assert.deepEqual(await events(),[]);await pilot.close();
});
test('a grant cannot authorize stale names, mixed surfaces, or someone else’s account',offline,async t=>{
  const {config,run,pilot,state,events}=await build(t);
  for(const options of [{exclusiveReversible:false},{sameMarkFamily:false},{rootId:'rack,body'},{kind:'auto'}])
    await assert.rejects(attachSwitchPanel({...config,...options}),/panel-unavailable/);
  state.labels[0]='Other';
  assert.equal((await run('Trim')).status,'handoff');
  state.labels[0]='Trim';state.epoch='different';
  assert.equal((await run('Trim')).status,'handoff');
  assert.equal(state.reads,0);assert.deepEqual(await events(),[]);await pilot.close();
});
test('a submit button and an overlay block observation before it leaves the host',offline,async t=>{
  const {run,pilot,page,state,events}=await build(t);
  await page.locator('#c2').evaluate(el=>el.type='submit');
  assert.equal((await run('Trim')).status,'handoff');
  await page.locator('#c2').evaluate(el=>el.type='button');
  await page.evaluate(()=>{const popup=document.createElement('dialog');document.body.append(popup);popup.showModal();});
  assert.equal((await run('Trim')).status,'handoff');
  assert.equal(state.reads,0);assert.deepEqual(await events(),[]);await pilot.close();
});
test('first painted panel without alignment evidence declines instead of guessing',offline,async t=>{
  const {config,page,pilot,state,events}=await build(t);
  await pilot.close();
  await page.addStyleTag({content:'i{display:none}'});
  const second=await attachSwitchPanel(config);
  const r=await second.run({text:'Bass',on:true});
  assert.equal(r.status,'handoff');
  assert.equal(r.reason,'unknown-mark-layout');
  assert.deepEqual(await events(),[]);assert.equal(state.reads,0);await second.close();
});
test('time-reversed owner revision cannot authorize identical pixels',offline,async t=>{
  const {state,pilot,run,events}=await build(t);
  state.revision=3;
  state.onRead=()=>{state.revision=2;};
  const r=await run('Trim');
  assert.equal(r.status,'handoff');assert.deepEqual(await events(),[]);await pilot.close();
});
test('withheld or asynchronous authorization never starts an observer',offline,async t=>{
  const {config,state,events,pilot}=await build(t);
  await pilot.close();
  for(const scope of [()=>null,()=>Promise.reject(Error('revoked')),()=>({...state,labels:['One','ONE']})])
    await assert.rejects(attachSwitchPanel({...config,scope}),/panel-unavailable/);
  assert.deepEqual(await events(),[]);assert.equal(state.reads,0);
});
test('a slow teacher can be abandoned and closed without delayed dispatch',offline,async t=>{
  const {state,pilot,events}=await build(t);
  let release,started;
  const entered=new Promise(resolve=>{started=resolve;});
  const delayed=new Promise(resolve=>{release=resolve;});
  const controller=new AbortController();
  state.onRead=async()=>{started();await delayed;};
  const call=pilot.run({text:'Trim',on:true,signal:controller.signal});
  try{
    await entered;controller.abort();
    const result=await call;
    assert.equal(result.pendingHost,true);
    await assert.rejects(pilot.run({text:'Trim',on:true}),/panel-unavailable/);
    await pilot.close();
  }finally{release();}
  await new Promise(r=>setImmediate(r));
  assert.deepEqual(await events(),[]);
});
test('pixel OCR sees masked marks, never receives a requested label, and transfers',offline,async t=>{
  const {config,pilot,go,state,events}=await build(t,'checkbox');
  await pilot.close();
  let scans=0;
  const pixelOCR=async(png,options)=>{
    assert.deepEqual(Object.keys(options),['signal']);
    const {width,height,pixels}=rgbPlane(png);
    const x=state.visit?756:64,at=3*(108*width+x);
    assert.deepEqual(pixels.subarray(at,at+3),pixels.subarray(at-90,at-87));
    scans++;
    return {width,height,lines:state.labels.map((text,i)=>({
      text,confidence:1,x:state.visit?580:112,y:88+120*i,width:110,height:40}))};
  };
  const p=await attachSwitchPanel({...config,pixelOCR});
  try{
    for(const text of ['Trim','Bass','Gain','Clap']){
      if(text==='Clap')await go();
      const r=await p.run({text,on:true,allowLocal:true});
      assert.equal(r.status,'changed',JSON.stringify(r));
      assert.equal(r.route,text==='Clap'?'local':'agent');
    }
    assert.equal(scans,2);assert.equal(state.reads,6);assert.equal((await events()).length,4);
  }finally{await p.close();}
});
test('empty OCR never falls back to DOM and a misnamed inventory cannot reach the teacher',offline,async t=>{
  const {config,pilot,state,events}=await build(t,'painted');
  await pilot.close();
  for(const labels of [[],['Trim','Gain','Bass']]){
    const p=await attachSwitchPanel({...config,pixelOCR:async()=>({width:820,height:510,
      lines:labels.map((text,i)=>({text,confidence:1,x:112,y:88+120*i,width:110,height:40}))})});
    try{
      const r=await p.run({text:'Trim',on:true,allowLocal:true});
      assert.equal(r.status,'handoff');assert.equal(r.dispatched,false);
      assert.equal(state.reads,0);assert.deepEqual(await events(),[]);
    }finally{await p.close();}
  }
});
test('Playwright can prepare a new visit while the next target is unknown',offline,async t=>{
  const {run,pilot,go,events,state}=await build(t);
  try{
    for(const text of ['Trim','Bass','Gain'])assert.equal((await run(text)).status,'changed');
    await go();
    const before=await events(),ready=await pilot.prepare();
    assert.equal(ready.status,'prepared',JSON.stringify(ready));
    assert.deepEqual(await events(),before);assert.equal(state.reads,6);
    const result=await run('Echo');
    assert.equal(result.status,'changed');
    assert.equal(result.watch.mode,'prepared');
    assert.deepEqual((await events()).at(-1),['c2',true]);assert.equal(state.reads,6);
  }finally{await pilot.close();}
});
test('one planned request holds the Playwright lease across observation and decision',offline,async t=>{
  const {run,pilot,go,state,events}=await build(t,'checkbox');
  try{
    for(const text of ['Trim','Bass','Gain'])await run(text);
    await go();
    const decide=async({signal})=>{
      await assert.rejects(run('Clap'),/panel-unavailable/);
      assert.equal(signal.aborted,false);
      return {text:'Echo',on:true};
    };
    const result=await pilot.runPlanned({decide,revision:()=>7,allowLocal:true});
    assert.equal(result.status,'changed',JSON.stringify(result));
    assert.equal(result.route,'local');assert.equal(state.reads,6);
    assert.deepEqual((await events()).at(-1),['c2',true]);
    assert.ok(result.timing.delivered&&result.timing.scanFinished);
  }finally{await pilot.close();}
});
test('new Chromium page checks a real change before reusing a retained indicator',
  {...offline,skip:offline.skip||!['linux','darwin'].includes(process.platform)},async t=>{
    const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
    const directory=fs.mkdtempSync(path.join(os.tmpdir(),'rl-panel-'));
    t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
    const memory={directory,domain:'checkbox-sandbox',retainCrops:true};
    for(const fresh of [true,false]){
      const {config,pilot,state,events}=await build(t,'checkbox');
      await pilot.close();
      const app=await attachSwitchPanel({...config,memory});
      try{
        assert.equal(app.counts().stage,fresh?'cold':'recheck');
        for(const text of state.labels){
          const r=await app.run({text,on:true,allowLocal:true});
          assert.equal(r.status,'changed',JSON.stringify(r));
          assert.equal(r.route,fresh||text==='Trim'?'agent':'local');
        }
        assert.equal(state.reads,fresh?6:2);
        assert.deepEqual(await events(),[['c0',true],['c1',true],['c2',true]]);
        assert.deepEqual(await app.saveAndClose(),{saved:true});
      }finally{await app.close();}
    }
  });

test('Playwright accepts its own three passive frames once and rejects a copied ticket',offline,async t=>{
  const {pilot,state,events}=await build(t,'checkbox');
  const until=new AbortController().signal;
  const request=visitTicket=>pilot.runPlanned({visitTicket,revision:()=>1,decide:()=>({text:'Trim',on:true})});
  try{
    const observed=await pilot.observeVisit({until,maxFrames:3});
    assert.equal(observed.status,'observed');
    assert.equal(state.reads,0);assert.deepEqual(await events(),[]);
    const r=await request(observed.ticket);
    assert.equal(r.status,'changed',JSON.stringify(r));
    assert.equal(r.watch.earlierSamples,3);assert.ok(r.watch.liveSamples>=1&&r.watch.spanMs>=300);
    const again=await request(observed.ticket);
    assert.equal(again.reason,'visit-ticket-invalid');
    const next=await pilot.observeVisit({until,maxFrames:1});
    const copy=await request({...next.ticket});
    assert.equal(copy.reason,'visit-ticket-invalid');
    assert.deepEqual(await events(),[['c0',true]]);
  }finally{await pilot.close();}
});

test('an isolated Playwright owner can freeze a return with newly built controls',offline,async t=>{
  let lease;
  const {state,go,page,pilot,run,events,draw}=await build(t,'painted',()=>lease);
  try{
    const names=state.labels;
    for(const name of names)assert.equal((await run(name)).status,'changed');
    const home=await page.screenshot();
    await go();
    assert.equal((await run('Drop')).watch.mode,'observe');
    state.visit++;state.labels=names;
    await draw();
    await page.evaluate(()=>{
      document.getElementById('rack').className='';
      for(const el of document.querySelectorAll('button'))el.classList.add('lit');
    });
    assert.deepEqual(await page.screenshot(),home);
    const ctl=new AbortController();
    lease={signal:ctl.signal,visit:state.visit};
    const r=await run('Bass',false);
    assert.equal(r.status,'changed',JSON.stringify(r));
    assert.equal(r.watch.mode,'locked-return');assert.equal(r.watch.samples,2);
    assert.equal(r.route,'local');assert.equal(state.reads,6);
    assert.deepEqual((await events()).at(-1),['c1',true]);
    ctl.abort();
  }finally{await pilot.close();}
});
