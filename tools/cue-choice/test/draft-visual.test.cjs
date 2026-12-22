'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {attachDraftTable}=require('../playwright/index.cjs');
const {open,populate,rounds,earliest,practice}=require('../draft-practice.cjs');
const {rgbPlane}=require('../sdk.cjs');
let chromium;
try{({chromium}=require('playwright'));}catch(e){if(process.env.REPLAY_VIEWER||e.code!=='MODULE_NOT_FOUND')throw e;}
const offline={skip:!chromium,timeout:15000};
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};}
async function fixture(t){
  const app=await open(),{page}=app;
  const state={calls:0,captures:0,reply:()=>({op:'select',text:'Oak'})};
  await populate(page,rounds[0]);
  const screenshot=page.screenshot.bind(page);
  page.screenshot=async options=>{
    state.captures++;await state.onCapture?.();
    return screenshot(options);
  };
  const config={page,tableId:'queue',labelColumn:'Delivery',checkColumn:'Preview',
    allowScreenshots:true,reversibleDraft:true,
    decideFromImage(frame,opts){state.calls++;return state.reply(frame,opts);}};
  const adapter=await attachDraftTable(config);
  t.after(async()=>{try{await adapter.close();}finally{await app.close();}});
  const run=extra=>adapter.run({instruction:earliest,on:true,reuseChoice:true,...extra});
  const actual=()=>page.locator('input').evaluateAll(els=>els.map(e=>e.checked));
  return {config,adapter,page,state,run,actual};
}
test('image access requires consent and cannot fall back to the structured teacher',offline,async t=>{
  const {adapter,config,state}=await fixture(t);
  await adapter.close();
  for(const allowScreenshots of [false,'true',1,undefined])
    await assert.rejects(attachDraftTable({...config,allowScreenshots}),/screenshots-not-authorized/);
  await assert.rejects(attachDraftTable({...config,decide:()=>{}}),/invalid-draft/);
  assert.equal(state.captures+state.calls,0);
});
test('a teacher sees just the current crop, dimensions, owner goal and abort signal',offline,async t=>{
  const {page,run,state,actual}=await fixture(t);
  await page.evaluate(()=>{
    const outside=document.createElement('div');
    outside.style.cssText='position:absolute;top:10px;right:12px;background:rgb(255,0,255);padding:20px';
    outside.textContent='private outside text';
    document.body.append(outside);
  });
  const full=rgbPlane(await page.screenshot());
  assert.ok(full.pixels.includes(Buffer.from([255,0,255,255,0,255])));
  state.captures=0;
  let checked=false;
  state.reply=(f,opts)=>{
    assert.deepEqual(Object.keys(f).sort(),['goal','height','png','width']);
    assert.deepEqual(Object.keys(opts),['signal']);
    assert.ok(!opts.signal.aborted);
    assert.ok(f.goal.includes(earliest)&&!/(Oak|2026-10|private outside|Due)/.test(f.goal));
    assert.equal(f.png.length,f.png.buffer.byteLength);
    const image=rgbPlane(f.png);
    assert.ok(f.width<page.viewportSize().width&&f.height<page.viewportSize().height);
    assert.deepEqual([image.width,image.height],[f.width,f.height]);
    for(let i=0;i<image.pixels.length;i+=3)assert.notEqual(image.pixels.readUIntBE(i,3),0xff00ff);
    checked=true;
    return {op:'select',text:'Ash'};
  };
  const r=await run();
  assert.ok(checked,JSON.stringify(r));assert.equal(r.status,'changed');
  assert.deepEqual(await actual(),[false,false,true,false]);
  assert.equal(state.calls,1);assert.equal(state.captures,2);
});
test('only a point inside one checkbox in crop pixels can identify a row',offline,async t=>{
  const {page,run,state,actual}=await fixture(t);
  const point=await page.evaluate(()=>{
    const a=document.querySelector('table').getBoundingClientRect();
    const b=document.querySelectorAll('input')[1].getBoundingClientRect();
    return {op:'click',x:Math.floor(b.x+b.width/2)-Math.ceil(a.x),y:Math.floor(b.y+b.height/2)-Math.ceil(a.y)};
  });
  for(const reply of [{...point,x:10},{...point,y:point.y+.1},{...point,y:0},{...point,x:3000},
    {...point,button:0},{op:'key',key:'2'},{op:'select',text:'oak'},{op:'select',text:'Oak',x:2},
    {op:'stop'},null,{op:'select',get text(){throw Error('must not read');}}]){
    state.reply=()=>reply;
    const r=await run();assert.equal(r.status,'handoff');assert.equal(r.dispatched,false);
    assert.equal(r.visual.captures,1);assert.equal(r.choice.accepted,false);
  }
  state.reply=()=>point;
  const r=await run();
  assert.equal(r.status,'changed');assert.deepEqual(await actual(),[false,true,false,false]);
});
test('changing a caption during capture prevents image delivery',offline,async t=>{
  const {page,state,run}=await fixture(t);
  state.onCapture=()=>page.evaluate(()=>{document.querySelector('caption').textContent='new task';});
  const r=await run();assert.equal(r.status,'handoff');assert.equal(state.calls,0);
});
test('a stylesheet change invisible to MutationObserver still vetoes a stale image',offline,async t=>{
  const {page,state,run}=await fixture(t);
  state.reply=async()=>{
    await page.evaluate(()=>document.styleSheets[0].insertRule('td{color:red}'));
    return {op:'select',text:'Oak'};
  };
  const r=await run();
  assert.equal(r.status,'handoff');assert.equal(r.reason,'draft-image-changed');
  assert.equal(r.visual.captures,2);assert.equal(r.dispatched,false);
});
test('a mutated teacher buffer and malformed protocol leave no evidence',offline,async t=>{
  const {state,run,actual}=await fixture(t);
  state.reply=f=>{f.png.fill(0);return {op:'select',text:'Oak'};};
  const r=await run();assert.equal(r.reason,'draft-image-mutated');assert.equal(r.choice.verified,0);
  state.reply=()=>{throw Object.assign(Error('private'),{code:'harness-protocol'});};
  const failed=await run();assert.equal(failed.reason,'harness-protocol');
  assert.equal(JSON.stringify(failed).includes('private'),false);
  assert.deepEqual(await actual(),[false,false,false,false]);
});
test('cancellation drains a pending browser read without starting the agent',offline,async t=>{
  const {state,run,adapter}=await fixture(t);
  const started=deferred(),release=deferred(),ctl=new AbortController();
  state.onCapture=()=>{started.resolve();return release.promise;};
  const result=run({signal:ctl.signal});await started.promise;
  ctl.abort();
  try{
    await new Promise(resolve=>setImmediate(resolve));
    await assert.rejects(adapter.close(),/draft-session-unavailable/);
    await assert.rejects(run(),/draft-session-unavailable/);
  }finally{release.resolve();}
  const r=await result;assert.equal(r.reason,'aborted');assert.equal(state.calls,0);
});
test('a late image reply cannot read a later request or send an input',offline,async t=>{
  const {state,run,actual}=await fixture(t);
  const started=deferred(),release=deferred(),ctl=new AbortController();
  state.reply=()=>{started.resolve();return release.promise;};
  const result=run({signal:ctl.signal});await started.promise;ctl.abort();
  const r=await result;assert.equal(r.reason,'aborted');assert.equal(r.visual.captures,1);
  state.reply=()=>({op:'select',text:'Yew'});
  const next=await run();assert.equal(next.status,'changed');
  release.resolve({op:'select',text:'Oak'});await new Promise(resolve=>setImmediate(resolve));
  assert.equal(state.captures,3);assert.deepEqual(await actual(),[false,false,false,true]);
});
test('fresh labels and columns cost no screenshots after two successful shadows',offline,async t=>{
  const {state,page,run}=await fixture(t);
  for(const [i,round] of rounds.entries()){
    const instruction=await populate(page,round);
    state.reply=()=>({op:'select',text:['Oak','Oak','Yew','Fir','Ash',null,null,'Hill'][i]});
    const n=state.captures,r=await run({instruction});
    const local=i===5||i===6;
    assert.equal(r.status,'changed',JSON.stringify(r));
    assert.equal(r.visual.calls,local?0:1);
    assert.equal(state.captures-n,local?0:2);
    assert.equal(r.choice.source,local?'local':'agent');
  }
  assert.equal(state.calls,6);assert.equal(state.captures,12);
});
test('macOS screenshot OCR reads the isolated demo without structured answers',
  {skip:!chromium||process.platform!=='darwin',timeout:60000},async()=>{
    const out=await practice({ocr:true});
    assert.equal(out.calls,6);
    assert.deepEqual(out.entries.map(r=>r.selected),[1,1,4,2,3,2,3,1]);
    assert.deepEqual(out.entries.map(r=>r.visual.captures),[2,2,2,2,2,0,0,2]);
  });
test('an unrelated element painted behind the transparent caption cannot reach the agent',offline,async t=>{
  const {page,state,run}=await fixture(t);
  await page.evaluate(()=>{
    const behind=document.createElement('div');
    behind.style.cssText='position:absolute;top:10px;left:14px;pointer-events:none;z-index:-1';
    behind.textContent='not for the planner';document.body.append(behind);
  });
  const r=await run();
  assert.equal(r.reason,'draft-image-overlap');
  assert.equal(r.status,'handoff');assert.equal(state.calls+state.captures,0);
});
test('an image underneath a transparent table is refused before screenshot',offline,async t=>{
  const {page,state,run}=await fixture(t);
  await page.evaluate(()=>document.body.style.backgroundImage='linear-gradient(red,blue)');
  const r=await run();
  assert.equal(r.reason,'draft-image-overlap');assert.equal(state.calls+state.captures,0);
});
test('the target Harness bridge consumes the crop and a single label through an offline CLI double',offline,async t=>{
  const {config,adapter,actual}=await fixture(t);
  await adapter.close();
  const cp=require('node:child_process'),fs=require('node:fs'),path=require('node:path');
  const launch=cp.spawn;
  // Intercept both CLI entry points. Never launch a real model in tests.
  let prompt,view;
  t.mock.method(cp,'execFileSync',(bin,args)=>{
    assert.equal(path.basename(bin),'dsh');
    if(args[0]==='--version')return '0.0.0-test';
    return fs.readFileSync(args[3],'utf8');
  });
  t.mock.method(cp,'spawn',(bin,args,opts)=>{
    assert.equal(path.basename(bin),'dsh');
    assert.deepEqual(fs.readdirSync(opts.cwd),['screen.png']);
    view=opts.cwd;
    const frame=rgbPlane(fs.readFileSync(path.join(view,'screen.png')));
    assert.ok(frame.width<config.page.viewportSize().width);
    const output=[
      {type:'session'},
      {type:'tool_call',callId:'1',tool:'read_image',input:{path:'screen.png'}},
      {type:'tool_result',callId:'1',status:'completed'},
      {type:'final',text:'{"op":"select","text":"Fir"}'}
    ].map(e=>JSON.stringify(e)).join('\n');
    const code='process.stdin.resume();process.stdin.on("end",()=>process.stdout.write('+JSON.stringify(output)+'));';
    const child=launch(process.execPath,['-e',code],opts);
    const end=child.stdin.end.bind(child.stdin);
    child.stdin.end=data=>{prompt=data;return end(data);};
    return child;
  });
  const target=require('../../../vision/harness.cjs').createTargetHarness({allowScreenshots:true});
  const connected=await attachDraftTable({...config,decideFromImage:target.decide});
  try{
    const r=await connected.run({instruction:earliest,on:true});
    assert.equal(r.status,'changed',JSON.stringify(r));
    assert.equal(r.visual.calls,1);
    assert.ok(prompt.includes(earliest)&&!/(Oak|Fir|2026-10)/.test(prompt));
    assert.equal(fs.existsSync(view),false);
    assert.deepEqual(await actual(),[false,true,false,false]);
  }finally{await connected.close();}
});
