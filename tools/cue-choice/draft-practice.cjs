'use strict';
// No script, privileged API or application state in the example page.
// The test driver populates independent examples BETWEEN requests.
const assert=require('node:assert/strict');
const {attachDraftTable,createDraftMemory}=require('./playwright/index.cjs');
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
    const t=document.querySelector('table');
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
async function practice({reuseChoice=true,ocr=false,discover=false,reopen=false,forget=false,owner,examples=rounds}={}){
  assert.ok(!forget||reopen,'--forget requires --reopen');
  const started=performance.now();
  const memory=reopen?(owner??createDraftMemory()):undefined;
  let app,page,adapter,reader,calls=0;
  const entries=[];
  try{
    if(ocr)reader=require('./macos/ocr-worker.cjs').createMacOCRWorker({language:'en-US'});
    const visual=ocr?{allowScreenshots:true,decideFromImage:async(frame,opts)=>{
      calls++;
      return readExample(frame,await reader(frame.png,opts));
    }}:undefined;
    const columns=discover?{discover:true}:{tableId:'queue',labelColumn:'Delivery',checkColumn:'Preview'};
    const options={...columns,...(reopen?{memory,scope:'offline-deliveries'}:{}),
      reversibleDraft:true,...(visual??{decide({instruction,rows}){
        calls++;
        const list=[...rows].sort((a,b)=>a.values.Due.localeCompare(b.values.Due));
        return (instruction===earliest?list[0]:list.at(-1)).text;
      }})};
    for(const round of examples){
      if(!adapter||reopen){
        if(adapter){await adapter.close();await app.close();}
        if(forget)memory.clear();
        app=await open();page=app.page;
        if(discover)await page.locator('table').evaluate(t=>t.removeAttribute('id'));
        adapter=await attachDraftTable({page,...options});
      }
      const instruction=await populate(page,round),start=calls;
      const r=await adapter.run({instruction,on:true,reuseChoice});
      const actual=await page.locator('table input').evaluateAll(nodes=>nodes.map(node=>node.checked));
      const days=round[0],index=days.indexOf((round[2]?Math.max:Math.min)(...days));
      assert.equal(r.status,'changed',JSON.stringify(r));
      assert.deepEqual(actual,days.map((_,i)=>i===index));
      entries.push({step:entries.length+1,...(reopen?{memory:r.memory}:{}),...(discover?{mapping:r.mapping}:{}),...(ocr?{visual:r.visual}:{}),source:r.choice.source,stage:r.choice.stage,
        calls:calls-start,selected:actual.indexOf(true)+1,decisionMs:r.decisionMs,actual,wallMs:r.wallMs,dispatched:r.dispatched});
    }
  }finally{try{await adapter?.close();}finally{try{await reader?.close();}finally{await app?.close();}}}
  return {...(reopen?{reopen,forget,totalMs:performance.now()-started}:{}),
    teacher:ocr?'apple-vision-script':'scripted',input:'DOM checkbox activation',reuseChoice,calls,entries};
}
if(require.main===module){
  const args=process.argv.slice(2);
  assert.ok(args.every(x=>['--direct','--trace','--ocr','--discover','--reopen','--forget'].includes(x)));
  practice({reuseChoice:!args.includes('--direct'),ocr:args.includes('--ocr'),discover:args.includes('--discover'),
    reopen:args.includes('--reopen'),forget:args.includes('--forget')}).then(out=>{
    if(args.includes('--trace'))console.log(JSON.stringify(out));
    else{
      console.log('Offline Chromium / '+out.teacher+' / DOM activation / no model calls');
      if(out.entries[0].mapping)console.log('Discovered',JSON.stringify(out.entries[0].mapping));
      for(const e of out.entries)console.log(e.step,...(e.memory?[e.memory.padEnd(7)]:[]),e.source.padEnd(5),e.stage.padEnd(10),'row',e.selected,...(e.visual?['captures',e.visual.captures]:[]),Math.round(e.wallMs)+' ms');
      console.log('Scripted decisions',out.calls);
      if(out.reopen)console.log('Including browser lifecycles and checks',Math.round(out.totalMs)+' ms');
    }
  }).catch(e=>{console.error(e.message);process.exitCode=1;});
}
module.exports={practice,populate,rounds,earliest,latest,open};

// Demo teacher only. Receives the same screenshot and instruction as
// an image-only agent. It has no labels, DOM handle or fixture values.
function readExample({goal},scan){
  const stop={op:'stop'},lines=scan.lines;
  if(lines.some(l=>l.confidence<.95))return stop;
  const distinct=name=>lines.filter(l=>l.text===name).length===1;
  if(!['Delivery','Due','Preview'].every(distinct))return stop;
  const heading=lines.filter(l=>[earliest,latest].includes(l.text));
  if(heading.length!==1||!goal.includes(JSON.stringify(heading[0].text)))return stop;
  const columns=['Delivery','Due'].map(name=>lines.find(l=>l.text===name));
  const center=l=>l.y+l.height/2;
  const [labels,dates]=columns.map(header=>lines.filter(l=>l.y>header.y+header.height&&
    Math.abs(l.x-header.x)<header.height).sort((a,b)=>a.y-b.y));
  if(labels.length<2||labels.length!==dates.length||lines.length!==labels.length*2+4)return stop;
  if(!dates.every((l,i)=>/^\d{4}-\d\d-\d\d$/.test(l.text)&&distinct(l.text)&&distinct(labels[i].text)&&
    Math.abs(center(l)-center(labels[i]))<l.height/2))return stop;
  const ranked=dates.slice().sort((a,b)=>a.text.localeCompare(b.text));
  const hit=heading[0].text===earliest?ranked[0]:ranked.at(-1);
  return {op:'select',text:labels[dates.indexOf(hit)].text};
}
