'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createSelectionRouter}=require('../target-router.cjs');
const {createWebSelection}=require('../target-web.cjs');
const {createPixelPage}=require('../pixel-web.cjs');
let chromium;
try{({chromium}=require('playwright'));}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}

// Standard controls on an offline page. No application-provided answer,
// metadata, custom validator or model. Only the test observes real input.
const html=`<!doctype html><meta charset="utf-8">
<style>
body{margin:16px;color:#222;background:white;font:18px/24px sans-serif}
h1{font:20px/26px sans-serif;margin:0 0 8px}
p,label{display:block;box-sizing:border-box;height:40px;width:240px;margin:0 0 4px;padding:8px 14px}
p{background:#eee}label{background:#fafafa}input{margin:0 12px 0 0}
label:has(input:checked){background:#234;color:white}
aside{display:block;height:12px;width:12px;background:#ddd}
</style>
<main><h1>Requested finish</h1><p id="sample">Satin</p>
<label><input type="radio" name="finish">Matte</label>
<label><input type="radio" name="finish">Satin</label>
<label><input type="radio" name="finish">Gloss</label>
</main><aside></aside>`;
const referenceGoal='Select the finish shown below the heading.';
const scope='private-fixture',viewport={width:320,height:284};
const options={skip:!chromium};
async function setup(t){
  const browser=await chromium.launch({headless:true,args:['--disable-gpu']});
  t.after(()=>browser.close());
  return async function trial({text='Satin',verify,prepare}={}){
    const page=await browser.newPage({offline:true,serviceWorkers:'block',
      acceptDownloads:false,deviceScaleFactor:1,viewport});
    await page.route('**/*',r=>r.abort());
    await page.setContent(html);
    await page.evaluate(()=>{
      window.presses=0;
      document.addEventListener('mousedown',e=>{if(e.isTrusted)window.presses++;},true);
    });
    if(prepare)await page.evaluate(prepare);
    const host=createPixelPage({page,context:'private-finish',reversibleSurface:true,
      authorize:()=> 'exclusive-preview'});
    const readSelection=createWebSelection({page,selector:'main > label',reference:'#sample'});
    const decisions=[];
    const router=createSelectionRouter({host,readSelection,referenceGoal,measure:true,
      decide(...args){decisions.push(args);return {op:'select',text};},
      ...(verify?{verify}:{})});
    const run=(goal=referenceGoal)=>router.run({scope,goal,timeoutMs:15000});
    const inspect=()=>page.evaluate(()=>({presses:window.presses,
      selected:[...document.querySelectorAll('input:checked')].map(n=>n.parentElement.textContent)}));
    const close=async()=>{readSelection.close();host.close();await page.close();};
    return {page,router,run,decisions,inspect,close};
  };
}

test('a visible reference confirms one native radio choice without an application judge',options,async t=>{
  const trial=await setup(t),f=await trial();
  const png=await f.page.screenshot(),r=await f.run();
  assert.deepEqual([r.status,r.route,r.acceptedOutcome],['selected','agent',true],r.reason);
  assert.deepEqual([r.selection.method,r.selection.status],['reference','confirmed']);
  assert.deepEqual(await f.inspect(),{presses:1,selected:['Satin']});
  assert.equal(f.decisions.length,1);
  const [view,opts]=f.decisions[0];
  assert.deepEqual(view,{png,...viewport,goal:referenceGoal});
  assert.deepEqual(Reflect.ownKeys(opts),['signal']);
  assert.ok(opts.signal instanceof AbortSignal);
  assert.deepEqual([f.router.counts().reviews,f.router.counts().stateReads],[0,2]);
  assert.doesNotMatch(JSON.stringify(r),/private-|Satin|iVBOR/);
  await f.close();
});

test('a reference may veto a mismatch but never redirects the click or approves another goal',options,async t=>{
  const trial=await setup(t);
  const wrong=await trial({text:'Gloss'});
  const r=await wrong.run();
  assert.equal(r.reason,'reference-mismatch');
  assert.deepEqual(await wrong.inspect(),{presses:0,selected:[]});
  await wrong.close();
  const changed=await trial();
  const other=await changed.run(referenceGoal+' Choose the alternative instead.');
  assert.equal(other.reason,'unverified-goal');
  assert.deepEqual(await changed.inspect(),{presses:0,selected:[]});
  await changed.close();
});

test('an undeclared goal requires a strict independent review of only the resulting image',options,async t=>{
  const trial=await setup(t),goal='Choose a glossy finish.';
  for(const verdict of [true,1]){
    const reviews=[];
    const f=await trial({text:'Gloss',verify(...args){reviews.push(args);return verdict;}});
    const r=await f.run(goal);
    assert.deepEqual([r.status,r.selection?.method],[verdict===true?'selected':'inspect','review']);
    assert.deepEqual(await f.inspect(),{presses:1,selected:['Gloss']});
    assert.equal(reviews.length,1);
    assert.equal(reviews[0].length,2);
    const [review,opts]=reviews[0];
    assert.deepEqual(review,{goal,after:await f.page.screenshot()});
    assert.deepEqual(Reflect.ownKeys(opts),['signal']);
    assert.ok(opts.signal instanceof AbortSignal);
    assert.equal(f.router.counts().reviews,1);
    await f.close();
  }
});

test('same-looking replacement nodes or unrelated paint veto the receipt without a retry',options,async t=>{
  const trial=await setup(t);
  for(const prepare of [
    ()=>document.addEventListener('change',()=>{
      const row=document.querySelector('label');
      row.replaceWith(row.cloneNode(true));
    },{once:true}),
    ()=>document.addEventListener('change',()=>{
      document.querySelector('aside').style.backgroundColor='black';
    },{once:true})
  ]){
    const f=await trial({prepare});
    const r=await f.run();
    assert.deepEqual([r.status,r.acceptedOutcome,r.reason],['inspect',false,'selection-changed']);
    assert.deepEqual(await f.inspect(),{presses:1,selected:['Satin']});
    assert.equal((await f.run()).reason,'needs-reset');
    assert.equal(f.decisions.length,1);
    assert.deepEqual(await f.inspect(),{presses:1,selected:['Satin']});
    await f.close();
  }
});

test('a previously selected group or a hidden member is not a fresh authorized choice',options,async t=>{
  const trial=await setup(t);
  for(const [prepare,reason,selected] of [
    [()=>{document.querySelector('input').checked=true;},'already-selected',['Matte']],
    [()=>{const hidden=document.querySelector('input').cloneNode();hidden.hidden=true;
      document.body.append(hidden);},'selection-unavailable',[]]
  ]){
    const f=await trial({prepare});
    const r=await f.run();
    assert.deepEqual([r.reason,r.attempted],[reason,false]);
    assert.deepEqual(await f.inspect(),{presses:0,selected});
    await f.close();
  }
});

test('approval arriving after the panel is replaced cannot revive a stale selection',options,async t=>{
  const trial=await setup(t);
  const f=await trial({verify:async()=>{
    await f.page.evaluate(()=>{
      const reference=document.querySelector('#sample');
      reference.replaceWith(reference.cloneNode(true));
    });
    return true;
  }});
  const r=await f.run('Choose the middle finish.');
  assert.deepEqual([r.status,r.reason,r.acceptedOutcome],['inspect','selection-changed',false]);
  assert.deepEqual(await f.inspect(),{presses:1,selected:['Satin']});
  assert.equal(f.router.counts().reviews,1);
  await f.close();
});
