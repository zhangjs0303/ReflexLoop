'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createDraftMemory,attachDraftTable}=require('../playwright/index.cjs');
const {practice,open,populate,rounds,earliest,latest}=require('../draft-practice.cjs');
let chromium;
try{({chromium}=require('playwright'));}catch(e){if(process.env.REPLAY_VIEWER||e.code!=='MODULE_NOT_FOUND')throw e;}
const offline={skip:!chromium,timeout:30000};
async function setup(t){
  const memory=createDraftMemory(),app=await open(),{page}=app;
  t.after(()=>app.close());
  let client;
  const options={page,discover:true,reversibleDraft:true,memory,scope:'inbox',
    decide:task=>task.rows.slice().sort((a,b)=>a.values.Due.localeCompare(b.values.Due))[task.instruction===latest?task.rows.length-1:0].text};
  const attach=async patch=>{
    await client?.close();
    client=await attachDraftTable({...options,...patch});
    return client;
  };
  const run=async (i,patch={})=>{
    const instruction=await populate(page,rounds[i]);
    return client.run({instruction,on:true,reuseChoice:true,...patch});
  };
  const learn=async()=>{
    await attach();
    for(const i of [0,1,2,3,4])assert.equal((await run(i)).choice.source,'agent');
    assert.equal(client.counts().stage,'ready');
    await client.close();
  };
  t.after(()=>client?.close());
  return {memory,page,options,attach,run,learn};
}
test('a fresh Chromium process per request retains only opted-in evidence',offline,async()=>{
  const saved=await practice({reopen:true,discover:true});
  const cold=await practice({reopen:true,discover:true,forget:true});
  for(const trace of [cold,saved]){
    assert.ok(trace.totalMs>=trace.entries.reduce((sum,row)=>sum+row.wallMs,0));
  }
  assert.deepEqual(saved.entries.map(e=>e.memory),['new',...Array(6).fill('resumed'),'new']);
  assert.deepEqual(saved.entries.map(e=>e.source),[...Array(5).fill('agent'),'local','local','agent']);
  assert.deepEqual(saved.entries.map(e=>e.actual),cold.entries.map(e=>e.actual));
  assert.ok(cold.entries.every(e=>e.memory==='new'&&e.source==='agent'));
});
test('reopening never resets the audit budget or restores a vetoed rule',offline,async t=>{
  const {learn,attach,run,memory}=await setup(t);
  await learn();
  let checks=0;
  for(let i=1;i<=5;i++){
    await attach({approve:()=>{checks++;return true;}});
    const x=await run(5);
    assert.equal(x.choice.source,'local');assert.equal(x.choice.localSinceAudit,i);
  }
  assert.equal(checks,5);
  await attach();
  const audit=await run(6);
  assert.equal(audit.choice.source,'agent');assert.equal(audit.choice.localSinceAudit,0);
  await attach({approve:()=>false});
  const denied=await run(5);
  assert.equal(denied.dispatched,false);assert.equal(denied.choice.veto,true);
  await attach();
  const next=await run(6);
  assert.equal(next.choice.stage,'frozen');assert.equal(next.choice.source,'agent');
  assert.equal(memory.counts().tasks,1);
});
test('returning to an earlier goal works without transferring to another owner, URL, or polarity',offline,async t=>{
  const {learn,run,page,attach,memory}=await setup(t);
  await learn();await attach();
  assert.equal((await run(7)).memory,'new');
  assert.equal((await run(5)).choice.source,'local');
  assert.equal((await run(5,{on:false})).memory,'new');
  assert.equal((await run(6)).choice.source,'local');
  await attach({scope:'other'});
  assert.equal((await run(6)).memory,'new');
  await attach();
  await page.evaluate(()=>history.replaceState(null,'','#another'));
  assert.equal((await run(6)).memory,'new');
  await page.evaluate(()=>history.replaceState(null,'','about:blank'));
  assert.equal((await run(5)).choice.source,'local');
  assert.equal(memory.counts().tasks,5);
});
test('a new image agent cannot inherit a structured lesson or a previous page handle',offline,async t=>{
  const {learn,attach,run}=await setup(t);
  await learn();let seen=0;
  await attach({decide:undefined,allowScreenshots:true,decideFromImage:frame=>{
    seen++;assert.ok(Buffer.isBuffer(frame.png));return {op:'select',text:'Pine'};
  }});
  const r=await run(5);
  assert.equal(r.memory,'new');assert.equal(r.visual.captures,2);assert.equal(seen,1);
  await attach();
  assert.equal((await run(5)).choice.source,'local');
});
test('changed checkbox meaning is rejected across attachments before the teacher',offline,async t=>{
  const {learn,attach,page,run}=await setup(t);
  await learn();let calls=0;
  const client=await attach({decide:()=>{calls++;return 'Oak';}});
  await populate(page,rounds[0]);
  await page.locator('thead th').last().evaluate(th=>th.textContent='Archive');
  const r=await client.run({instruction:earliest,on:true,reuseChoice:true});
  assert.equal(r.reason,'draft-mapping-changed');assert.equal(r.dispatched,false);assert.equal(calls,0);
  await attach();
  assert.equal((await run(6)).choice.source,'local');
});
test('memory is exclusive and unforgeable by JSON, failed attach releases it, clear removes evidence',offline,async t=>{
  const {learn,attach,options,run,memory}=await setup(t);
  await learn();
  for(const patch of [{memory:JSON.parse(JSON.stringify(memory))},{scope:undefined},{scope:'  '},{memory:undefined}]){
    await assert.rejects(attachDraftTable({...options,...patch}),/draft-memory/);
  }
  const stub={evaluateHandle:async()=>{throw Error('failed');}};
  await assert.rejects(attachDraftTable({...options,page:stub}),/failed/);
  assert.equal(memory.counts().busy,false);
  const client=await attach();
  assert.throws(()=>memory.clear(),/draft-memory-busy/);
  await assert.rejects(attachDraftTable({...options,page:stub}),/draft-memory-busy/);
  await client.close();memory.clear();
  assert.equal(memory.counts().tasks,0);
  await attach();
  assert.equal((await run(5)).memory,'new');
});
test('uncertain effect locks memory across reopen until reviewed and cleared',offline,async t=>{
  const {learn,attach,page,run,memory}=await setup(t);
  await learn();const client=await attach();
  await page.evaluate(()=>document.addEventListener('click',e=>e.preventDefault(),{once:true}));
  assert.equal((await run(5)).status,'inspect');
  await client.close();
  assert.equal(memory.counts().blocked,true);assert.equal(memory.counts().tasks,0);
  await assert.rejects(attach(),/draft-memory-review/);
  memory.clear();
  await attach();assert.equal((await run(5)).choice.source,'agent');
});
test('memory evicts the least recently used context and never assumes a missing one',offline,async t=>{
  const {memory,attach,run}=await setup(t);
  await attach({caption:earliest});
  for(let i=0;i<8;i++)assert.equal((await run(0,{instruction:'Batch '+i})).memory,'new');
  assert.equal((await run(0,{instruction:'Batch 0'})).memory,'resumed');
  assert.equal((await run(0,{instruction:'Batch 8'})).memory,'new');
  assert.equal((await run(0,{instruction:'Batch 1'})).memory,'new');
  assert.equal(memory.counts().tasks,8);
});
test('a cancelled late teacher cannot use the next owner or count as evidence',offline,async t=>{
  const {attach,run,page}=await setup(t);
  let started,release,oldGrants=0,newGrants=0;
  const entered=new Promise(resolve=>{started=resolve;});
  const reply=new Promise(resolve=>{release=resolve;});
  const ctl=new AbortController();
  await attach({decide:()=>{started();return reply;},approve:()=>{oldGrants++;return true;}});
  const previous=run(0,{signal:ctl.signal});
  await entered;ctl.abort();
  const first=await previous;
  assert.equal(first.status,'handoff');assert.equal(first.dispatched,false);
  await attach({approve:()=>{newGrants++;return true;}});
  release('Oak');
  const r=await run(2);
  assert.equal(r.choice.verified,1);
  assert.equal(oldGrants,0);assert.equal(newGrants,1);
  assert.deepEqual(await page.locator('input').evaluateAll(xs=>xs.map(x=>x.checked)),[false,false,false,true]);
});
test('repeated data across attachments cannot advance the second shadow',offline,async t=>{
  const {attach,run}=await setup(t);
  for(const i of [0,1,2,3,3,3]){
    await attach();
    const r=await run(i);
    assert.equal(r.choice.source,'agent');
    if(i===3)assert.equal(r.choice.shadows,1);
  }
  await attach();assert.equal((await run(4)).choice.stage,'ready');
});
