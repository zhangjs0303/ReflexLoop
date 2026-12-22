'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {open,populate,rounds,earliest}=require('../draft-practice.cjs');
const {attachDraftTable,inspectDraftTable,createDraftMemory}=require('../playwright/index.cjs');
let chromium;
try{({chromium}=require('playwright'));}catch(e){if(process.env.REPLAY_VIEWER||e.code!=='MODULE_NOT_FOUND')throw e;}
const offline={skip:!chromium,timeout:30000};
const radioGroup='preview',request={instruction:earliest,on:true,reuseChoice:true};
async function fixture(t){
  const {page,close}=await open();
  t.after(close);
  await page.evaluate(()=>{
    window.clicks=[];
    document.addEventListener('click',e=>window.clicks.push(e.isTrusted),true);
    document.body.insertAdjacentHTML('beforeend','<input type="radio" checked name="theme"><input type="radio" name="theme"><input type="checkbox" checked>');
  });
  async function show(n=0,initial=1,group=radioGroup){
    await populate(page,rounds[n]);
    await page.locator('table input').evaluateAll((boxes,[i,g])=>{
      boxes.forEach((box,j)=>{box.type='radio';box.name=g;box.checked=j===i;});
    },[initial,group]);
  }
  await show();
  const box=i=>page.locator('table input').nth(i);
  const state=()=>page.evaluate(()=>[window.clicks,[...document.querySelectorAll('input')].map(x=>x.checked)]);
  const opts={page,discover:true,radioGroup,reversibleDraft:true,decide:t=>t.rows[0].text,approve:()=>true};
  const attach=async (more={})=>{
    const adapter=await attachDraftTable({...opts,...more});
    t.after(()=>adapter.close());return adapter;
  };
  return {page,box,show,state,opts,attach};
}
test('native radio selection replaces exactly the previous member, then skips a repeated target',offline,async t=>{
  const {page,attach,state}=await fixture(t);
  const inspection=await inspectDraftTable({page,caption:earliest,radioGroup});
  assert.equal(inspection.mapping.radioGroup,radioGroup);
  assert.equal((await inspectDraftTable({page,caption:earliest})).status,'handoff');
  const grants=[];
  const a=await attach({approve:(_,goal,{mapping})=>{grants.push([mapping.previousSelection,goal.text]);return true;}});
  const first=await a.run(request),repeat=await a.run(request);
  assert.deepEqual([first.route,first.status,repeat.status,repeat.dispatched],['native-radio','changed','already',false]);
  assert.deepEqual(grants,[['Fir','Oak'],['Oak','Oak']]);
  assert.deepEqual(await state(),[[false],[true,false,false,false,true,false,true]]);
  await assert.rejects(a.run({...request,on:false}),/invalid-draft/);
});
test('explicit group, prior selection and independent policy are required',offline,async t=>{
  const {page,show,attach,state,opts}=await fixture(t);
  for(const overrides of [{approve:undefined},{radioGroup:'  '},{discover:false}])
    await assert.rejects(attachDraftTable({...opts,...overrides}),/invalid/);
  const cases=[
    ()=>show(0,-1),
    ()=>show(0,0,'other'),
    ()=>page.evaluate(()=>document.body.insertAdjacentHTML('beforeend','<input type="radio" name="preview" hidden>')),
    ()=>page.locator('table input').first().evaluate(x=>x.name='other'),
    ()=>page.locator('table input').first().evaluate(x=>x.type='checkbox'),
    ()=>page.locator('table input').first().evaluate(x=>x.disabled=true),
    ()=>page.locator('table input').first().evaluate(x=>x.style.appearance='none'),
    ()=>page.locator('table input').first().evaluate(x=>x.setAttribute('form','foreign'))
  ];
  let calls=0;
  const a=await attach({decide:()=>{calls++;return 'Oak';}});
  for(const mutate of cases){
    await page.locator('body > input[hidden]').evaluateAll(xs=>xs.forEach(x=>x.remove()));
    await show();
    await mutate();
    const r=await a.run(request);
    assert.equal(r.status,'handoff',JSON.stringify(r));
  }
  assert.equal(calls,0);assert.deepEqual((await state())[0],[]);
});
test('trusted selection teaches a fresh layout. A local veto leaves the old selection intact',offline,async t=>{
  const {show,box,attach,state}=await fixture(t);
  let index;
  const reviews=[],grants=[];
  const a=await attach({decide:undefined,agentOwnsInput:true,agentStep:()=>box(index).check(),
    verifyObserved:(_,goal,{mapping})=>{
      reviews.push([mapping.previousSelection,goal.text]);return true;},
    approve:(_,goal,{mapping})=>{
      grants.push([mapping.previousSelection,goal.text]);return false;}});
  for(const [i,[days]] of rounds.slice(0,6).entries()){
    index=days.indexOf(Math.min(...days));
    await show(i,(index+1)%days.length);
    const r=await a.run(request);
    assert.equal(r.status,i===5?'handoff':'changed',JSON.stringify(r));
  }
  assert.equal(reviews.length,5);
  assert.deepEqual(grants,[['Fog','Pine']]);
  assert.deepEqual(await state(),[[true,true,true,true,true],[false,false,true,true,false,true]]);
});
test('a peer changed without a DOM mutation blocks before dispatch',offline,async t=>{
  const {page,attach,state}=await fixture(t);
  const a=await attach({approve:async()=>{
    await page.locator('body > input').nth(1).evaluate(x=>x.checked=true);
    return true;
  }});
  const r=await a.run(request);
  assert.deepEqual([r.status,r.dispatched],['handoff',false]);
  assert.deepEqual((await state())[0],[]);
});
test('unexpected effects on another group or the target quarantine input',offline,async t=>{
  const {page,attach,state,show}=await fixture(t);
  for(const action of ['peer','cancel','wrong','checkbox']){
    await show();
    await page.evaluate(action=>{
      const q=s=>document.querySelectorAll(s);
      q('body > input')[0].checked=true;
      q('table input')[0].addEventListener('click',e=>{
        if(action==='cancel')e.preventDefault();
        if(action==='wrong')q('table input')[3].checked=true;
        if(action==='peer')q('body > input')[1].checked=true;
        if(action==='checkbox')q('body > input')[2].checked=false;
      },{once:true});
    },action);
    const m=createDraftMemory();
    const a=await attach({memory:m,scope:'x'});
    const n=(await state())[0].length;
    const r=await a.run(request);
    assert.deepEqual([r.status,r.dispatched,m.counts().blocked],['inspect',true,true],action);
    assert.equal((await state())[0].length,n+1);
    await a.close();
  }
});
test('visual proposal describes a single radio choice. It cannot fall back across control types',offline,async t=>{
  const {attach,state}=await fixture(t);
  const a=await attach({decide:undefined,allowScreenshots:true,decideFromImage:({goal})=>{
    assert.match(goal,/only selected radio option/);
    assert.doesNotMatch(goal,/checkbox/);
    return {op:'select',text:'Ash'};
  }});
  const out=await a.run(request);
  assert.equal(out.status,'changed',JSON.stringify(out));
  assert.deepEqual(await state(),[[false],[false,false,true,false,true,false,true]]);
});
