'use strict';
// No script, privileged API or application state in the example page.
// The test driver populates independent examples BETWEEN requests.
const assert=require('node:assert/strict');
const {attachDraftTable}=require('./playwright/index.cjs');
const earliest='Preview the earliest delivery',latest='Preview the latest delivery';
const rounds=[
  [[1,2,3,4]],[[2,5,6,7]],[[5,4,3,1]],[[7,1,4,6]],[[2,4,1,6]],
  [[21,8,15],['Lake','Pine','Fog']],[[27,30,9,11],['Hill','Park','Bay','Elm'],false,true],
  [[30,27,9,11],['Hill','Park','Bay','Elm'],true,true]
];
async function populate(page,[days,names=['Oak','Fir','Ash','Yew'],reverse=false,swap=false]){
  const instruction=reverse?latest:earliest;
  const fields=swap?['Preview','Due','Delivery']:['Delivery','Due','Preview'];
  const data=days.map((d,i)=>[names[i],'2026-10-'+String(d).padStart(2,'0')]);
  await page.evaluate(({fields,data,instruction})=>{
    const t=document.getElementById('queue');
    t.replaceChildren();t.createCaption().textContent=instruction;
    const head=t.createTHead().insertRow();
    for(const f of fields){
      const cell=document.createElement('th');cell.textContent=f;head.append(cell);
    }
    const body=t.createTBody();
    for(const [name,date] of data){
      const row=body.insertRow();
      for(const f of fields){
        const cell=row.insertCell();
        if(f==='Preview'){
          const box=document.createElement('input');box.type='checkbox';cell.append(box);
        }else cell.textContent=f==='Delivery'?name:date;
      }
    }
  },{fields,data,instruction});
  return instruction;
}
async function open(){
  const browser=await require('playwright').chromium.launch({headless:true,args:['--disable-background-networking']});
  try{
    const page=await browser.newPage({offline:true,serviceWorkers:'block'});
    await page.route('**/*',r=>r.abort());
    await page.setContent('<!doctype html><meta charset="utf-8"><style>table{font:18px Arial;border-collapse:collapse}th,td,caption{padding:8px 16px;text-align:left}td{border:1px solid #aaa}</style><table id="queue"></table>');
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
    return {page,close:()=>browser.close()};
  }catch(e){await browser.close();throw e;}
}
async function practice({reuseChoice=true}={}){
  const app=await open(),{page}=app;
  let adapter,calls=0;
  const entries=[];
  try{
    adapter=await attachDraftTable({page,tableId:'queue',labelColumn:'Delivery',checkColumn:'Preview',
      reversibleDraft:true,decide({instruction,rows}){
        calls++;
        const list=[...rows].sort((a,b)=>a.values.Due.localeCompare(b.values.Due));
        return (instruction===earliest?list[0]:list.at(-1)).text;
      }});
    for(const round of rounds){
      const instruction=await populate(page,round),start=calls;
      const r=await adapter.run({instruction,on:true,reuseChoice});
      const actual=await page.locator('#queue input').evaluateAll(nodes=>nodes.map(node=>node.checked));
      const days=round[0],index=days.indexOf((round[2]?Math.max:Math.min)(...days));
      assert.equal(r.status,'changed',JSON.stringify(r));
      assert.deepEqual(actual,days.map((_,i)=>i===index));
      entries.push({step:entries.length+1,source:r.choice.source,stage:r.choice.stage,
        calls:calls-start,selected:actual.indexOf(true)+1,decisionMs:r.decisionMs,actual,wallMs:r.wallMs,dispatched:r.dispatched});
    }
    return {teacher:'scripted',input:'DOM checkbox activation',reuseChoice,calls,entries};
  }finally{try{await adapter?.close();}finally{await app.close();}}
}
if(require.main===module){
  const args=process.argv.slice(2);
  assert.ok(args.every(x=>['--direct','--trace'].includes(x)));
  practice({reuseChoice:!args.includes('--direct')}).then(out=>{
    if(args.includes('--trace'))console.log(JSON.stringify(out));
    else{
      console.log('Offline Chromium / scripted agent / DOM activation / no model calls');
      for(const e of out.entries)console.log(e.step,e.source.padEnd(5),e.stage.padEnd(10),'row',e.selected,Math.round(e.wallMs)+' ms');
      console.log('Scripted decisions',out.calls);
    }
  }).catch(e=>{console.error(e.message);process.exitCode=1;});
}
module.exports={practice,populate,rounds,earliest,latest,open};
