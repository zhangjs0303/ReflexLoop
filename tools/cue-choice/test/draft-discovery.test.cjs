'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {inspectDraftTable,attachDraftTable}=require('../playwright/index.cjs');
const {open,populate,practice,rounds,earliest}=require('../draft-practice.cjs');
let chromium;
try{({chromium}=require('playwright'));}catch(e){if(process.env.REPLAY_VIEWER||e.code!=='MODULE_NOT_FOUND')throw e;}
const offline={skip:!chromium,timeout:20000};
const expected={labelColumn:'Delivery',checkColumn:'Preview',fields:[{column:'Due',kind:'date'}]};
async function setup(t){
  const app=await open(),{page}=app;
  t.after(()=>app.close());
  await populate(page,rounds[0]);
  await page.evaluate(()=>{
    document.querySelector('table').removeAttribute('id');
    window.clicks=0;document.addEventListener('click',()=>window.clicks++,true);
  });
  const inspect=(caption=earliest)=>inspectDraftTable({page,caption});
  const opts={page,reversibleDraft:true,discover:true,decide:task=>task.rows[0].text};
  const attach=async options=>{
    const client=await attachDraftTable({...opts,...options});
    t.after(()=>client.close());
    return (instruction=earliest)=>client.run({instruction,on:true,reuseChoice:true});
  };
  return {page,inspect,attach,opts};
}
test('inspect is read only and returns only structure and row count',offline,async t=>{
  const {page,inspect,opts}=await setup(t);
  await page.evaluate(()=>{
    const other=document.querySelector('table').cloneNode(true);
    other.caption.textContent='Other';
    document.body.prepend(other);
  });
  const before=await page.content();
  const report=await inspect();
  assert.deepEqual(report,{status:'ready',mapping:expected,rowCount:4});
  assert.ok(Object.isFrozen(report.mapping.fields[0]));
  assert.equal(await page.content(),before);
  assert.equal(await page.evaluate(()=>window.clicks),0);
  assert.equal((await inspect('preview the earliest delivery')).reason,'draft-table-ambiguous');
  for(const extra of [{reversibleDraft:false},{tableId:'queue'},{labelColumn:'Delivery'},{checkColumn:'Preview'}]){
    await assert.rejects(attachDraftTable({...opts,...extra}),/invalid-draft/);
  }
});
test('no ID, new names, layout and goal changes preserve the explicit route',offline,async()=>{
  const manual=await practice(),auto=await practice({discover:true});
  assert.equal(auto.calls,6);
  for(const [i,e] of auto.entries.entries()){
    assert.deepEqual(e.mapping,expected);
    for(const k of ['actual','source','calls','stage','dispatched'])assert.deepEqual(e[k],manual.entries[i][k]);
  }
});
test('independent numeric and flag columns, Chinese row names and a separate instruction',offline,async t=>{
  const {page,inspect,attach}=await setup(t);
  await page.locator('table').evaluate(table=>{
    table.innerHTML='<caption>工单预览</caption><thead><tr><th>有效</th><th>选中</th><th>项目</th><th>分数</th></tr></thead>'+
      '<tbody>'+[['false','甲',90],['true','乙',25],['true','丙',52]].map(([ok,name,n])=>
      '<tr><td>'+ok+'</td><td><input type="checkbox" aria-label="'+name+'"></td><th scope="row">'+name+'</th><td>'+n+'</td></tr>').join('')+'</tbody>';
  });
  const {mapping}=await inspect('工单预览');
  assert.deepEqual(mapping,{labelColumn:'项目',checkColumn:'选中',
    fields:[{column:'分数',kind:'number'},{column:'有效',kind:'flag'}]});
  let seen;
  const run=await attach({caption:'工单预览',expectedMapping:mapping,
    decide:task=>task.rows.filter(r=>r.values.有效).sort((a,b)=>b.values.分数-a.values.分数)[0].text,
    approve:(_,goal,opts)=>{seen=opts.mapping;return goal.text==='丙';}});
  assert.equal((await run('选择有效项目里分数最高的一项')).status,'changed');
  assert.deepEqual(seen,mapping);
  assert.deepEqual(await page.locator('input').evaluateAll(xs=>xs.map(x=>x.checked)),[false,false,true]);
});
test('numeric IDs need row semantics on every row, duplicate references fail closed',offline,async t=>{
  const {page,inspect}=await setup(t);
  await page.locator('tbody tr').evaluateAll(rows=>rows.forEach((r,i)=>{
    r.cells[0].textContent=String(100+i);r.cells[0].id='item'+i;
    if(i)r.querySelector('input').setAttribute('aria-labelledby',r.cells[0].id);
  }));
  assert.equal((await inspect()).reason,'draft-columns-ambiguous');
  await page.locator('input').first().evaluate(box=>box.setAttribute('aria-labelledby','item0'));
  assert.deepEqual((await inspect()).mapping,expected);
  await page.evaluate(()=>document.body.appendChild(document.createElement('div')).id='item0');
  assert.equal((await inspect()).status,'handoff');
});
test('duplicate captions, multiple controls, conflicting labels and ambiguous types never reach an image agent',offline,async t=>{
  const {page,attach}=await setup(t);
  let calls=0;
  const run=await attach({decide:undefined,allowScreenshots:true,decideFromImage:()=>{calls++;return {op:'stop'};}});
  for(const kind of ['hidden','visible','caption','accessible','checkbox','conflict','ambiguous','invalid-date','duplicate-name']){
    await populate(page,rounds[0]);
    await page.evaluate(kind=>{
      const table=document.querySelector('table'),r=table.tBodies[0].rows[0];
      if(kind==='hidden'||kind==='visible'){
        const extra=table.cloneNode(true);extra.hidden=kind==='hidden';table.after(extra);
      }
      if(kind==='caption')table.appendChild(document.createElement('caption')).textContent='Other';
      if(kind==='accessible')table.setAttribute('aria-label','Other');
      if(kind==='checkbox')r.cells[1].replaceChildren(r.querySelector('input').cloneNode());
      if(kind==='conflict'){
        r.cells[0].outerHTML='<th scope="row">Oak</th>';
        r.querySelector('input').setAttribute('aria-label',r.cells[1].textContent);
      }
      if(kind==='ambiguous')for(const row of table.tBodies[0].rows)row.cells[1].textContent='Zone'+row.rowIndex;
      if(kind==='invalid-date')r.cells[1].textContent='2026-02-30';
      if(kind==='duplicate-name')r.cells[0].textContent='Fir';
    },kind);
    const r=await run();
    assert.equal(r.status,'handoff',kind);assert.equal(r.dispatched,false,kind);
    assert.equal(r.visual.captures,0,kind);
    await page.evaluate(()=>{
      document.querySelectorAll('table')[1]?.remove();
      document.querySelector('table').removeAttribute('aria-label');
    });
  }
  assert.equal(calls,0);assert.equal(await page.evaluate(()=>window.clicks),0);
});
test('binding rejects a new control before the first choice and changed types later',offline,async t=>{
  const {page,inspect,attach}=await setup(t);
  const {mapping}=await inspect();
  let calls=0;
  const run=await attach({expectedMapping:mapping,decide:task=>{calls++;return task.rows[0].text;}});
  await page.locator('thead th').last().evaluate(th=>th.textContent='Archive');
  assert.equal((await run()).reason,'draft-mapping-changed');
  assert.equal(calls,0);
  await populate(page,rounds[6]);
  assert.equal((await run()).status,'changed');
  await page.locator('tbody tr').evaluateAll(rows=>rows.forEach((r,i)=>r.cells[1].textContent=String(i)));
  assert.equal((await run()).reason,'draft-mapping-changed');
  assert.equal(calls,1);assert.equal(await page.evaluate(()=>window.clicks),1);
});
test('image route uses inferred headers, then refuses drift without recapturing',offline,async t=>{
  const {page,attach}=await setup(t);
  await page.locator('thead th').first().evaluate(h=>h.textContent='Parcel');
  let frame;
  const run=await attach({decide:undefined,allowScreenshots:true,decideFromImage:f=>{
    frame=f;return {op:'select',text:'Oak'};
  }});
  const first=await run();
  assert.equal(first.status,'changed');assert.equal(first.visual.captures,2);
  assert.deepEqual(Object.keys(frame).sort(),['goal','height','png','width']);
  assert.match(frame.goal,/"Parcel"/);assert.match(frame.goal,/"Preview"/);assert.doesNotMatch(frame.goal,/Oak/);
  await populate(page,rounds[1]);
  const next=await run();
  assert.equal(next.reason,'draft-mapping-changed');assert.equal(next.visual.captures,0);
});
