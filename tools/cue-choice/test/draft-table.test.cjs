'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {attachDraftTable}=require('../playwright/draft-table.cjs');
const {open,populate,rounds,earliest,latest,practice}=require('../draft-practice.cjs');
let chromium;
try{({chromium}=require('playwright'));}catch(e){if(process.env.REPLAY_VIEWER||e.code!=='MODULE_NOT_FOUND')throw e;}
const offline={skip:!chromium,timeout:15000};
const deferred=()=>{let resolve;const promise=new Promise(f=>{resolve=f;});return {resolve,promise};};
async function demo(t,opts={}){
  const app=await open(),{page}=app;
  t.after(()=>app.close());
  const state={calls:0,grants:0};
  await populate(page,rounds[0]);
  await page.evaluate(()=>{
    window.events=[];
    document.addEventListener('click',e=>window.events.push([e.target.type,e.isTrusted]),true);
  });
  const config={page,tableId:'queue',labelColumn:'Delivery',checkColumn:'Preview',reversibleDraft:true,
    async decide(task,ctx){
      state.calls++;state.task=task;await state.during?.(ctx);
      return state.answer??task.rows[0].text;
    },
    async approve(task,action){state.grants++;return (await state.allow?.(task,action))??true;},...opts};
  const adapter=await attachDraftTable(config);
  t.after(()=>adapter.close());
  const run=options=>adapter.run({instruction:earliest,on:true,reuseChoice:true,...options});
  const events=()=>page.evaluate(()=>window.events);
  return {page,run,adapter,state,events,config};
}
test('identical results on fresh names, reordered columns and a reversed instruction',offline,async()=>{
  const direct=await practice({reuseChoice:false}),reuse=await practice();
  assert.equal(direct.calls,8);assert.equal(reuse.calls,6);
  assert.deepEqual(direct.entries.map(e=>e.actual),reuse.entries.map(e=>e.actual));
  assert.deepEqual(reuse.entries.map(e=>e.source),['agent','agent','agent','agent','agent','local','local','agent']);
});
test('explicit consent, one owner, native event, no-op and a new request to turn off',offline,async t=>{
  const {run,config,events,adapter,state}=await demo(t);
  await assert.rejects(attachDraftTable(config),/invalid-draft/);
  assert.equal((await run()).status,'changed');
  assert.equal((await run()).status,'already');
  assert.equal((await run({on:false})).status,'changed');
  assert.deepEqual(await events(),[['checkbox',false],['checkbox',false]]);
  assert.equal(state.grants,3);
  assert.deepEqual(state.task.rows[0],{text:'Oak',values:{Due:'2026-10-01'}});
  await adapter.close();
  await assert.rejects(attachDraftTable({...config,reversibleDraft:false}),/invalid-draft/);
  await assert.rejects(run(),/draft-session-unavailable/);
});
test('pinned caption supports a separately supplied goal and exact accessible names',offline,async t=>{
  const {page,state,run}=await demo(t,{caption:earliest});
  await page.evaluate(()=>{
    const rows=document.querySelectorAll('tbody tr');
    rows[0].cells[0].id='oak';rows[0].querySelector('input').setAttribute('aria-labelledby','oak');
    rows[1].querySelector('input').setAttribute('aria-label','Fir');
  });
  assert.equal((await run({instruction:latest})).status,'changed');
  assert.equal(state.task.instruction,latest);
});
test('integer and boolean columns transfer across a rebuilt table with new row names',offline,async t=>{
  const {page,state,run}=await demo(t,{caption:earliest});
  const examples=[[[9,6,4,3],[0,1,1,0],1],[[3,2,8,4],[1,0,0,1],3],
    [[6,8,4,7],[1,0,1,0],0],[[1,3,4,7],[0,1,1,0],2],[[10,5,7,8],[0,1,0,1],3]];
  for(const [i,[nums,flags,j]] of examples.entries()){
    await page.evaluate(({i,nums,flags})=>{
      const table=document.querySelector('table'),head=table.tHead.rows[0];
      head.cells[1].textContent='Score';
      if(i===0){const th=document.createElement('th');th.textContent='Eligible';head.append(th);}
      Array.from(table.tBodies[0].rows).forEach((r,k)=>{
        r.cells[0].textContent='Item'+i+k;r.cells[1].textContent=nums[k];
        if(i===0)r.insertCell();r.cells[3].textContent=Boolean(flags[k]);
        r.querySelector('input').checked=false;
      });
      table.replaceWith(table.cloneNode(true));
    },{i,nums,flags});
    state.answer=i===4?'no teacher on transfer':'Item'+i+j;
    const r=await run({instruction:'Preview the highest scoring eligible item'});
    assert.equal(r.status,'changed',JSON.stringify(r));
    assert.equal(r.choice.source,i===4?'local':'agent');
    assert.equal(state.calls,Math.min(i+1,4));
    const values=await page.locator('input').evaluateAll(nodes=>nodes.map(el=>el.checked));
    assert.deepEqual(values,nums.map((_,k)=>k===j));
    assert.equal(typeof state.task.rows[0].values.Score,'number');
    assert.equal(typeof state.task.rows[0].values.Eligible,'boolean');
  }
});
for(const [name,edit] of [
  ['identical replacement',()=>{const el=document.querySelector('input');el.replaceWith(el.cloneNode(true));}],
  ['transient popup',()=>{const el=document.createElement('div');document.body.append(el);el.remove();}],
  ['restored caption',()=>{const t=document.querySelector('caption'),old=t.textContent;t.textContent='x';t.textContent=old;}],
  ['changed checked property',()=>{document.querySelectorAll('input')[1].checked=true;}],
  ['other input',()=>document.body.dispatchEvent(new Event('keydown'))],
  ['resized panel',()=>window.dispatchEvent(new Event('resize'))],
  ['reordered rows',()=>{const body=document.querySelector('tbody');body.append(body.rows[0]);}]
])test('no activation after '+name,offline,async t=>{
  const {state,page,run,events}=await demo(t);
  state.during=()=>page.evaluate(edit);
  const r=await run();
  assert.equal(r.status,'handoff',JSON.stringify(r));assert.equal(r.dispatched,false);
  assert.equal(r.choice.accepted,false);assert.deepEqual(await events(),[]);
});
test('reject malformed or unsafe tables before the teacher gets data',offline,async t=>{
  const {page,run,state,events}=await demo(t);
  for(const fault of ['wrong caption','duplicate','form','readonly','half','hidden','covered','aria','date','extra','text']){
    await populate(page,rounds[0]);
    await page.evaluate(fault=>{
      const table=document.querySelector('table'),r=table.tBodies[0].rows[0],box=r.querySelector('input');
      if(fault==='wrong caption')table.caption.textContent='Else';
      if(fault==='duplicate')r.cells[0].textContent='Fir';
      if(fault==='form')box.setAttribute('form','absent');
      if(fault==='readonly')box.readOnly=true;
      if(fault==='half')box.indeterminate=true;
      if(fault==='hidden')r.hidden=true;
      if(fault==='covered'){
        const d=document.createElement('dialog');document.body.append(d);d.showModal();
      }
      if(fault==='aria')box.setAttribute('aria-label','Other');
      if(fault==='date')r.cells[1].textContent='2026-02-30';
      if(fault==='extra')r.cells[2].append(box.cloneNode());
      if(fault==='text')r.cells[1].textContent='no date';
    },fault);
    assert.equal((await run()).status,'handoff',fault);
    await page.evaluate(()=>document.querySelector('dialog')?.remove());
  }
  assert.equal(state.calls,0);assert.deepEqual(await events(),[]);
});
test('approval is still required on a local choice and a refusal freezes the rule',offline,async t=>{
  const {state,run,page,events}=await demo(t);
  for(const r of rounds.slice(0,5)){
    await populate(page,r);
    state.answer=['Oak','Fir','Ash','Yew'][r[0].indexOf(Math.min(...r[0]))];
    assert.equal((await run()).status,'changed');
  }
  state.allow=()=>false;
  await populate(page,rounds[5]);
  const r=await run();
  assert.equal(r.choice.source,'local');assert.equal(r.choice.stage,'frozen');
  assert.equal(r.dispatched,false);assert.equal(state.grants,6);assert.equal((await events()).length,5);
});
for(const what of ['abort','deadline'])test('discard a late decision on '+what,offline,async t=>{
  const {run,state,events,adapter}=await demo(t);
  const ctl=new AbortController(),started=deferred(),release=deferred();
  state.during=()=>{started.resolve();return release.promise;};
  const work=run({signal:ctl.signal,dispatchWithinMs:what==='deadline'?230:4000});
  await started.promise;
  try{
    await assert.rejects(run(),/draft-session-unavailable/);
    await assert.rejects(adapter.close(),/draft-session-unavailable/);
    if(what==='abort')ctl.abort();
    const r=await work;
    assert.equal(r.reason,what==='abort'?'aborted':'dispatch-expired');
    assert.equal(r.status,'handoff');assert.equal(r.dispatched,false);
  }finally{release.resolve();}
  await new Promise(done=>setImmediate(done));assert.equal(state.grants,0);
  assert.deepEqual(await events(),[]);
});
for(const fault of ['prevent','peer','async','navigation'])test('inspect any uncertain activation without retry on '+fault,offline,async t=>{
  const {page,run,events}=await demo(t);
  await page.evaluate(fault=>{
    document.querySelector('input').addEventListener('click',e=>{
      if(fault==='prevent')e.preventDefault();
      if(fault==='peer')document.querySelectorAll('input')[1].checked=true;
      if(fault==='async')queueMicrotask(()=>{e.target.checked=false;});
      if(fault==='navigation')history.pushState({},'', '#new');
    });
  },fault);
  const r=await run();assert.equal(r.status,'inspect',JSON.stringify(r));
  assert.equal(r.choice.accepted,false);assert.equal(r.dispatched,true);
  await assert.rejects(run(),/draft-session-unavailable/);
  assert.equal((await events()).length,1);
});
