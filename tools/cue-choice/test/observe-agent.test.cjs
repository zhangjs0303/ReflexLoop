'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {open,populate,rounds,earliest}=require('../draft-practice.cjs');
const {attachDraftTable,createDraftMemory}=require('../playwright/index.cjs');
let chromium;
try{({chromium}=require('playwright'));}catch(e){if(process.env.REPLAY_VIEWER||e.code!=='MODULE_NOT_FOUND')throw e;}
const offline={skip:!chromium,timeout:30000};
async function fixture(t){
  const app=await open(),{page}=app;
  t.after(()=>app.close());
  await populate(page,rounds[0]);
  await page.evaluate(()=>{
    window.events=[];
    document.addEventListener('click',e=>window.events.push(e.isTrusted),true);
  });
  const box=i=>page.getByRole('checkbox').nth(i);
  const opts={page,discover:true,agentOwnsInput:true,reversibleDraft:true,agentStep:()=>box(0).check(),
    verifyObserved:()=>true,approve:()=>true};
  async function attach(overrides={}){
    const adapter=await attachDraftTable({...opts,...overrides});
    t.after(()=>adapter.close());
    return adapter;
  }
  return {page,box,events:()=>page.evaluate(()=>window.events),opts,attach};
}
const request={instruction:earliest,on:true,reuseChoice:true};
test('observe real input once, ignore claimed answer, verify after input, gate local choice before input',offline,async t=>{
  const {page,events,box,attach}=await fixture(t);
  const seen=[],authorized=[];
  let pick,calls=0;
  const adapter=await attach({
    async agentStep({instruction,on}){
      assert.equal(instruction,earliest);assert.equal(on,true);
      calls++;await box(pick).check();
      return 'wrong answer';
    },
    async verifyObserved(task,goal){
      assert.equal(await box(pick).isChecked(),true);
      seen.push(goal.text);return goal.text===task.rows[pick].text;
    },
    async approve(_,goal){
      assert.equal((await events()).length,5);
      authorized.push(goal.text);return true;
    }
  });
  for(const [i,values] of rounds.slice(0,6).entries()){
    await populate(page,values);
    pick=values[0].indexOf(Math.min(...values[0]));
    const result=await adapter.run(request);
    assert.equal(result.status,'changed',JSON.stringify(result));
    assert.equal(result.executor,i===5?'local':'agent');
    assert.equal(await box(pick).isChecked(),true);
  }
  assert.equal(calls,5);
  assert.deepEqual(seen,['Oak','Oak','Yew','Fir','Ash']);
  assert.deepEqual(authorized,['Pine']);
  assert.deepEqual(await events(),[true,true,true,true,true,false]);
});
test('a step requires explicit input ownership and two independent checks',offline,async t=>{
  const {opts,events}=await fixture(t);
  for(const override of [{approve:undefined},{verifyObserved:undefined},{agentOwnsInput:false},
    {decide:()=>''},{discover:false},{decideFromImage:()=>''}]){
    await assert.rejects(attachDraftTable({...opts,...override}),/invalid-draft-agent/);
  }
  assert.deepEqual(await events(),[]);
});
test('ambiguous, untrusted and unverified inputs never cause a second dispatch or learning',offline,async t=>{
  const {page,box,events,attach}=await fixture(t);
  for(const [name,count,act] of [
    ['none',0,()=>{}],
    ['synthetic',1,()=>box(0).evaluate(b=>b.click())],
    ['programmatic',0,()=>box(0).evaluate(b=>b.checked=true)],
    ['twice',2,async()=>{await box(0).click();await box(1).click();}],
    ['changed',1,async()=>{await box(0).click();await page.locator('caption').evaluate(el=>{el.textContent+='!';});}],
    ['throw',1,async()=>{await box(0).click();throw Error('late error');}],
    ['deny',1,()=>box(0).click()]
  ]){
    await populate(page,rounds[0]);
    const prior=(await events()).length;
    const memory=createDraftMemory();
    let verified=0;
    const adapter=await attach({memory,scope:'watch',agentStep:act,
      verifyObserved(){verified++;return false;}});
    const r=await adapter.run(request);
    assert.equal(r.status,'inspect',name+JSON.stringify(r));
    assert.equal(r.choice.accepted,false,name);
    assert.equal(memory.counts().blocked,true);
    assert.equal((await events()).length-prior,count,name);
    assert.equal(verified,Number(name==='deny'),name);
    await assert.rejects(adapter.run(request),/draft-session-unavailable/);
    await adapter.close();
  }
});
test('a validated uncheck can be learned and prior page focus is allowed',offline,async t=>{
  const {page,box,events,attach}=await fixture(t);
  await box(2).check();await box(1).focus();
  const client=await attach({agentStep:()=>box(2).uncheck()});
  const out=await client.run({...request,on:false});
  assert.equal(out.status,'changed',JSON.stringify(out));
  assert.equal(await page.locator('input:checked').count(),0);
  assert.deepEqual(await events(),[true,true]);
});
