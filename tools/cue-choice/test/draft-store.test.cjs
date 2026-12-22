'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {openJournalVault}=require('../sdk.cjs');
const {attachDraftTable,openDraftMemory,eraseStoredDraftMemory}=require('../playwright/index.cjs');
const {open,populate,rounds,earliest}=require('../draft-practice.cjs');
const {restart}=require('../restart-practice.cjs');
const posix=['darwin','linux'].includes(process.platform);
let chromium;
try{({chromium}=require('playwright'));}catch(e){if(process.env.REPLAY_VIEWER||e.code!=='MODULE_NOT_FOUND')throw e;}
const local={skip:!posix},browser={skip:!chromium||!posix,timeout:45000};
function store(t){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'draft-store-test-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  return {directory,domain:'private-agent-01',retainEvidence:true};
}
function inspect(options,edit){
  const v=openJournalVault(path.join(options.directory,'.reflexloop-draft'));
  try{
    const record=v.read();
    if(edit){edit(record);v.save(record);}
    return record;
  }finally{v.close();}
}
async function setup(t){
  const opts=store(t),app=await open(),{page}=app;
  t.after(()=>app.close());
  const state={calls:0,grants:0};
  const defaults={page,reversibleDraft:true,scope:'account-01',discover:true,
    decide:task=>{state.calls++;return task.rows.slice().sort((a,b)=>a.values.Due.localeCompare(b.values.Due))[0].text;},
    approve:()=>{state.grants++;return true;}};
  const visit=async(i,patch={})=>{
    const memory=openDraftMemory(opts);
    let client;
    try{
      const instruction=await populate(page,rounds[i]);
      client=await attachDraftTable({...defaults,...patch,memory});
      return await client.run({instruction,on:true,reuseChoice:true});
    }finally{await client?.close();memory.saveAndClose();}
  };
  const learn=async()=>{for(let i=0;i<5;i++)assert.equal((await visit(i)).choice.source,'agent');};
  return {opts,visit,learn,state,page,defaults};
}
test('one new Node process per request continues a partial lesson and reuses only on steps six and seven',browser,()=>{
  const saved=restart(),cold=restart({forget:true});
  assert.equal(new Set(saved.entries.map(x=>x.worker)).size,8);
  assert.deepEqual(saved.entries.map(e=>e.source),[...Array(5).fill('agent'),'local','local','agent']);
  assert.deepEqual(saved.entries.map(e=>e.actual),cold.entries.map(e=>e.actual));
  assert.equal(saved.calls,6);assert.equal(cold.calls,8);
  assert.ok(saved.totalMs>0&&cold.totalMs>0);
});
test('exclusive checkout, domain separation, explicit retention, erasure and one-shot close',local,t=>{
  const opts=store(t);
  for(const patch of [{domain:''},{directory:'../other'},{retainEvidence:false},{retentionMs:0},{extra:true}]){
    assert.throws(()=>openDraftMemory({...opts,...patch}),/draft-store-options/);
  }
  const first=openDraftMemory(opts);
  assert.throws(()=>openDraftMemory(opts),/vault-busy/);
  assert.throws(()=>eraseStoredDraftMemory(opts),/vault-busy/);
  first.saveAndClose();
  assert.throws(()=>first.saveAndClose(),/draft-memory-closed/);
  assert.throws(()=>openDraftMemory({...opts,domain:'other'}),/draft-domain-mismatch/);
  assert.throws(()=>eraseStoredDraftMemory({...opts,domain:'other'}),/vault-invalid/);
  openDraftMemory(opts).discardAndClose();
  eraseStoredDraftMemory(opts);
  assert.deepEqual(fs.readdirSync(path.join(opts.directory,'.reflexloop-draft')),[]);
});
test('the decoded record has no raw page content, names, fields, URL, row numbers, authority or ready flag',browser,async t=>{
  const {learn,opts,visit}=await setup(t);await learn();await visit(5);
  const data=inspect(opts);
  assert.equal(data.items.length,1);
  const journal=data.items[0].journal;
  assert.deepEqual(Object.keys(journal).sort(),['events','identity']);
  assert.equal(journal.events.length,6);
  for(const event of journal.events.slice(0,5)){
    assert.deepEqual(Object.keys(event).sort(),['input','name','slot','votes']);
    assert.match(event.votes,/^[yn-]+$/);
    for(const key of ['input','name','slot'])assert.match(event[key],/^[a-f0-9]{64}$/);
  }
  assert.equal(journal.events.at(-1),'local');
  const text=JSON.stringify(data);
  for(const word of [opts.domain,'account-01',earliest,'Preview','Delivery','Due','about:blank','Oak','Fir','2026-10','ready','approve']){
    assert.ok(!text.includes(word),word);
  }
  openDraftMemory(opts).discardAndClose();
  assert.equal((await visit(5)).memory,'new');
});
test('audit, authorization veto and frozen state survive checkout',browser,async t=>{
  const {learn,visit,state}=await setup(t);await learn();
  for(let i=1;i<=5;i++)assert.equal((await visit(5)).choice.localSinceAudit,i);
  assert.equal(state.calls,5);assert.equal(state.grants,10);
  assert.equal((await visit(6)).choice.source,'agent');
  const no=await visit(5,{approve:()=>false});
  assert.equal(no.dispatched,false);assert.equal(no.choice.veto,true);
  const after=await visit(5);
  assert.equal(after.choice.stage,'frozen');assert.equal(after.choice.source,'agent');
});
test('unconfirmed activation leaves a review marker and no history even after startup',browser,async t=>{
  const {learn,page,visit,opts,defaults}=await setup(t);await learn();
  await page.evaluate(()=>document.addEventListener('click',e=>e.preventDefault(),{once:true}));
  assert.equal((await visit(5)).status,'inspect');
  const memory=openDraftMemory(opts);
  assert.equal(memory.counts().blocked,true);assert.equal(memory.counts().tasks,0);
  await assert.rejects(attachDraftTable({...defaults,memory}),/draft-memory-review/);
  memory.clear();memory.saveAndClose();
  assert.equal((await visit(5)).memory,'new');
});
test('bad evidence and fabricated local receipts never dispatch',browser,async t=>{
  const {learn,visit,opts,state}=await setup(t);
  await learn();
  inspect(opts,v=>{v.items[0].journal.events.unshift('local');});
  const result=await visit(6);
  assert.equal(result.reason,'draft-invalid-history');assert.equal(result.dispatched,false);
  assert.equal(state.calls,5);assert.equal(state.grants,5);
  inspect(opts,v=>{v.items[0].journal.events=[{votes:'bad'}];});
  assert.equal((await visit(6)).reason,'draft-invalid-history');
  assert.equal(state.calls,5);
});
test('a stale record expires even if recently saved, and cannot be used after the retention window',browser,async t=>{
  const {learn,visit,opts,page,defaults}=await setup(t);
  await learn();
  inspect(opts,v=>{v.born-=86400001;});
  assert.equal((await visit(5)).memory,'new');
  const memory=openDraftMemory(opts);
  const client=await attachDraftTable({...defaults,memory});
  assert.throws(()=>memory.saveAndClose(),/draft-memory-busy/);
  const now=Date.now();
  t.mock.method(Date,'now',()=>now+86400001);
  const r=await client.run({instruction:earliest,on:true,reuseChoice:true});
  assert.equal(r.reason,'draft-history-expired');assert.equal(r.dispatched,false);
  await client.close();
  assert.throws(()=>memory.saveAndClose(),/draft-history-expired/);
  assert.equal(inspect(opts).blocked,true);
  assert.equal(await page.locator('input:checked').count(),1);
});
test('when the bounded journal is full, the next decision starts cold',browser,async t=>{
  const {learn,visit,opts}=await setup(t);
  await learn();
  inspect(opts,v=>{
    const log=v.items[0].journal.events;
    while(log.length<256)log.push(log[4]);
  });
  const result=await visit(6);
  assert.equal(result.memory,'new');assert.equal(result.choice.source,'agent');
  assert.equal(result.choice.verified,1);
});
test('matching column names in a new layout reconstruct a filtered maximum without an old selector',browser,async t=>{
  const {opts,page,defaults}=await setup(t);
  const samples=[
    [[9,6,4,3],[0,1,1,0],1],[[3,2,8,4],[1,0,0,1],3],
    [[6,8,4,7],[1,0,1,0],0],[[1,3,4,7],[0,1,1,0],2],
    [[10,5,7,8],[0,1,0,1],3]];
  let calls=0;
  for(const [i,[scores,valid,winner]] of samples.entries()){
    await page.locator('table').evaluate((table,{i,scores,valid})=>{
      const header=['Item','Score','Active','Preview'];
      const cells=(row,tag)=>'<tr>'+(i%2?row.reverse():row).map(s=>'<'+tag+'>'+s+'</'+tag+'>').join('')+'</tr>';
      table.innerHTML='<caption>Review best available item</caption><thead>'+cells(header,'th')+'</thead><tbody>'+
        scores.map((n,k)=>cells(['Part'+i+'x'+k,n,String(!!valid[k]),'<input type="checkbox">'],'td')).join('')+'</tbody>';
    },{i,scores,valid});
    const memory=openDraftMemory(opts);
    const client=await attachDraftTable({...defaults,memory,decide:t=>{
      calls++;return t.rows.filter(r=>r.values.Active).sort((a,b)=>b.values.Score-a.values.Score)[0].text;
    }});
    try{
      const r=await client.run({instruction:'Review best available item',on:true,reuseChoice:true});
      assert.equal(r.choice.source,i===4?'local':'agent');
      assert.deepEqual(await page.locator('input').evaluateAll(xs=>xs.map(x=>x.checked)),scores.map((_,j)=>winner===j));
    }finally{await client.close();memory.saveAndClose();}
  }
  assert.equal(calls,4);
});
test('a contradictory answer at the first required audit revokes reuse after restarting',browser,async t=>{
  const {learn,visit}=await setup(t);await learn();
  for(let i=0;i<5;i++)assert.equal((await visit(5)).choice.source,'local');
  const conflict=await visit(5,{decide:()=> 'Lake'});
  assert.equal(conflict.choice.source,'agent');assert.equal(conflict.choice.stage,'frozen');
  const next=await visit(6);
  assert.equal(next.choice.source,'agent');assert.equal(next.choice.stage,'frozen');
});
