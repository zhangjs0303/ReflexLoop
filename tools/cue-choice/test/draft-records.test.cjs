'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {attachDraftTable,createDraftMemory}=require('../playwright/index.cjs');
const {open,rounds,populate,earliest}=require('../draft-practice.cjs');
let chromium;
try{({chromium}=require('playwright'));}catch(e){if(process.env.REPLAY_VIEWER||e.code!=='MODULE_NOT_FOUND')throw e;}
const offline={skip:!chromium,timeout:30000};
const route='https://queue.test/teams/blue/records/{id}/preview';
const url=(id,template=route)=>template.replace('{id}',id);
const run=(draft,recordId)=>draft.run({recordId,instruction:earliest,on:true,reuseChoice:true});

async function setup(t){
  const app=await open(),{page}=app,grants=[],calls=[],memory=createDraftMemory();
  t.after(()=>app.close());
  await page.route('**/*',r=>r.fulfill({status:200,contentType:'text/html',
    body:'<!doctype html><style>td,th,caption{padding:8px}</style><table></table>'}));
  async function load(href,i=0){
    await page.goto(href);
    await populate(page,rounds[i]);
    await page.evaluate(()=>{window.clicked=0;document.addEventListener('click',()=>window.clicked++,true);});
  }
  async function visit(id,patch={}){
    const draft=await attachDraftTable({page,scope:'owner-v1',recordRoute:route,memory,
      discover:true,reversibleDraft:true,
      decide(task){
        calls.push(task.instruction);
        assert.equal(Object.hasOwn(task,'recordId'),false);
        return task.rows.slice().sort((a,b)=>a.values.Due.localeCompare(b.values.Due))[0].text;
      },
      approve(task,goal,{mapping}){
        grants.push(mapping.recordId);return mapping.recordId===id;
      },...patch});
    try{return await run(draft,id);}
    finally{await draft.close();}
  }
  async function learn(){
    for(let i=0;i<5;i++){
      const id=String(730+i);
      await load(url(id),i);
      const r=await visit(id);
      assert.equal(r.status,'changed',JSON.stringify(r));
      assert.equal(r.choice.source,'agent');
    }
  }
  return {page,load,visit,calls,grants,memory,learn};
}
test('a trained rule follows only the declared record segment and rechecks each new owner grant',offline,async t=>{
  const {page,load,visit,learn,calls,grants,memory}=await setup(t);
  await learn();
  for(let i=0;i<6;i++){
    const id=String(801+i);
    await load(url(id),5);
    const r=await visit(id);
    assert.equal(r.status,'changed');
    assert.equal(r.choice.source,i===5?'agent':'local');
    assert.equal(await page.evaluate(()=>window.clicked),1);
    assert.equal(grants.at(-1),id);
    assert.equal(Object.hasOwn(r.mapping,'recordId'),false);
  }
  assert.equal(calls.length,6);
  assert.equal(memory.counts().tasks,1);
  await load(url('809'),6);
  assert.equal((await visit('809',{scope:'different-owner'})).memory,'new');
  const red=route.replace('blue','red');
  await load(url('809',red),6);
  assert.equal((await visit('809',{recordRoute:red})).memory,'new');
  await load(url('809'),6);
  const exact=await visit(undefined,{recordRoute:undefined});
  assert.equal(exact.memory,'new');
  assert.equal(memory.counts().tasks,4);
});
test('wrong id, tenant, site, action, query or fragment stops before capture, learning or input',offline,async t=>{
  const {page,load,visit,calls,grants,memory}=await setup(t);
  const good=url('123');
  let images=0;
  for(const href of [url('124'),good.replace('blue','red'),good.replace('queue.test','queue2.test'),
    good.replace('preview','submit'),good+'?mode=edit',good+'#review',good+'/']){
    await load(href);
    for(const patch of [{},{decide:undefined,allowScreenshots:true,decideFromImage(){images++;}}]){
      const r=await visit('123',patch);
      assert.equal(r.reason,'draft-record-mismatch');
      assert.equal(r.status,'handoff');
      assert.equal(r.dispatched,false);
      if(r.visual)assert.equal(r.visual.captures,0);
    }
    assert.equal(await page.evaluate(()=>window.clicked),0);
  }
  assert.equal(images+calls.length+grants.length,0);
  assert.equal(memory.counts().tasks,0);
});
test('no inferred ID, encoded path, glob or ambiguous template, and no implicit policy',offline,async t=>{
  const {load,visit,calls,grants}=await setup(t);
  await load(url('123'));
  for(const id of [undefined,null,123,'','../123','123/preview','123?','123%2F','１２３','123\n','x'.repeat(33)]){
    assert.equal((await visit(id)).reason,'draft-record-invalid');
  }
  for(const template of [url('123'),route+'/{id}',route+'?x=1',route.replace('https','http'),
    route.replace('blue','*'),route.replace('blue','..'),route.replace('queue','user@queue'),
    route.replace('queue','QUEUE'),route.replace('records','records%2f'),route.replace('{id}','ID-{id}')]){
    assert.equal((await visit('123',{recordRoute:template})).reason,'draft-record-invalid');
  }
  assert.equal((await visit('123',{recordRoute:undefined})).reason,'draft-record-invalid');
  for(const patch of [{approve:undefined},{memory:undefined},{discover:false}]){
    await assert.rejects(visit('123',patch),/invalid-record-policy/);
  }
  assert.equal(calls.length+grants.length,0);
  const uuid='6b486dbb-1a15-4541-84b6-79ad2e76ebe5';
  await load(url(uuid));
  assert.equal((await visit(uuid)).status,'changed');
});
test('same-document transitions including away and back invalidate a pending local choice',offline,async t=>{
  const {load,visit,learn,page,memory}=await setup(t);
  for(const back of [false,true]){
    memory.clear();
    await learn();
    await load(url('920'),5);
    const r=await visit('920',{approve:async()=>{
      await page.evaluate(({next,back})=>{
        const before=location.href;
        history.replaceState(null,'',next);
        if(back)history.replaceState(null,'',before);
      },{next:url('921'),back});
      return true;
    }});
    assert.equal(r.choice.source,'local');
    assert.equal(r.reason,'draft-changed');
    assert.notEqual(r.choice.stage,'ready');
    assert.equal(r.dispatched,false);
    assert.equal(await page.evaluate(()=>window.clicked),0);
  }
});
test('a changed column cannot inherit across records, and post-click routing requires inspection',offline,async t=>{
  const {load,visit,learn,page,memory,calls}=await setup(t);
  await learn();
  await load(url('880'),5);
  await page.locator('thead th').last().evaluate(el=>el.textContent='Release');
  assert.equal((await visit('880')).reason,'draft-mapping-changed');
  assert.equal(calls.length,5);
  assert.equal(await page.evaluate(()=>window.clicked),0);
  await load(url('881'),5);
  await page.evaluate(next=>document.addEventListener('click',()=>history.replaceState(null,'',next)),url('882'));
  const r=await visit('881');
  assert.equal(r.status,'inspect');
  assert.equal(await page.evaluate(()=>window.clicked),1);
  assert.equal(memory.counts().blocked,true);
});

test('renamed date column keeps the target policy and validates the source type',offline,async t=>{
  const {page,load,visit,calls}=await setup(t);
  const caption=earliest;
  for(let i=0;i<5;i++){
    await load(url(String(i)),i);
    assert.equal((await visit(String(i),{caption})).status,'changed');
  }
  const target=route.replace('queue.test','mirror.test'),id='999';
  const pairs=[['Name','Delivery'],['Pick','Preview'],['Arrival','Due']];
  const grants=[];
  const patch={caption,recordRoute:target,transferFrom:route,transferColumns:pairs,
    approve(task,goal,{mapping}){
      grants.push({task,goal,mapping});
      return mapping.transferURL===url(id,target)&&goal.text==='Pine';
    }};
  await load(url(id,target),5);
  await page.locator('th').evaluateAll((nodes,labels)=>nodes.forEach((n,i)=>n.textContent=labels[i]),['Name','Arrival','Pick']);
  const wrong=await visit(id,{...patch,transferColumns:[...pairs.slice(0,2),['Other','Due']]});
  assert.equal(wrong.reason,'draft-transfer-columns');
  assert.equal(grants.length,0);
  const r=await visit(id,patch);
  assert.equal(r.status,'changed',JSON.stringify(r));
  assert.equal(r.choice.source,'local');
  assert.equal(grants.length,1);
  const {task,mapping}=grants[0];
  assert.ok(Object.isFrozen(task.rows[0].values)&&Object.isFrozen(mapping.sourceColumns[0]));
  assert.deepEqual(mapping.sourceColumns,pairs);
  assert.equal(mapping.checkColumn,'Pick');
  assert.deepEqual(task.rows[1].values,{Arrival:'2026-10-08'});
  assert.equal(await page.locator('input:checked').count(),1);
  await page.locator('tbody tr').evaluateAll(rows=>rows.forEach((r,i)=>r.cells[1].textContent=String(5+i)));
  assert.equal((await visit(id,patch)).reason,'draft-mapping-changed');
  assert.equal(grants.length,1);
  assert.equal(await page.evaluate(()=>window.clicked),1);
  assert.equal(calls.length,5);
});

test('no field remapping outside transfer or with duplicate, swapped or executable fields',offline,async t=>{
  const {visit}=await setup(t);
  const pairs=[['Name','Delivery'],['Pick','Preview'],['Arrival','Due']];
  await assert.rejects(visit('22',{transferColumns:pairs}),{code:'draft-transfer-columns'});
  let touched=false;
  const getter=pairs.slice();
  Object.defineProperty(getter,0,{get(){touched=true;return pairs[0];}});
  for(const bad of [getter,new Proxy(pairs,{}),pairs.slice(1),[...pairs,pairs[2]],
    [...pairs.slice(0,2),['Arrival','Preview']],[...pairs.slice(0,2),['Preview','Due']],
    [...pairs.slice(0,2),['__proto__','Due']]]){
    await assert.rejects(visit('22',{caption:earliest,transferFrom:route.replace('blue','red'),
      transferColumns:bad}),{code:'draft-transfer-columns'});
  }
  assert.equal(touched,false);
});
