'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createRowHabit,createRecordedRowHabit}=require('../row-habit.cjs');
const {open,populate,rounds,earliest}=require('../draft-practice.cjs');
const {attachDraftTable,createDraftMemory}=require('../playwright/index.cjs');
const a=[[90,50,10,20,80,60],[1,0,1,1,0,1]];
const b=[[15,40,30,20,50],[1,0,1,0,1]];
const c=[[20,50,60,10,30,40],[0,1,1,1,0,1]];
const d=[[29,32,1,24,3],[1,1,0,1,1]];
function host(journal){
  let revision=0,answer;
  const actions=[],asked=[];
  const opts={revision:()=>revision,decide:task=>{
    asked.push(task.previousSelection);
    return task.rows[answer]?.text;
  },approve:()=>true,pilot:{async runPlanned({decide}){
    const goal=await decide({signal:new AbortController().signal});
    if(!goal)return {status:'handoff',dispatched:false};
    actions.push(goal.text);
    return {status:'changed',dispatched:true,timing:{delivered:true}};
  }}};
  const habit=journal?createRecordedRowHabit(opts,journal):createRowHabit(opts);
  async function run([values,flags],start,target,{tag='R',reuseChoice=true}={}){
    answer=target;
    const rows=values.map((n,i)=>({text:tag+i,values:{n,...(flags?{ok:!!flags[i]}:{})}}));
    const task={instruction:'unchanged',on:true,rows,revision:++revision};
    const out=await habit.run({task,previousSelection:tag+start,reuseChoice});
    return out.choice;
  }
  async function teach(){
    await run(a,0,2);
    await run(a,2,3);
    await run(b,1,2);
    assert.equal((await run(c,3,5)).stage,'ready');
  }
  return {habit,run,actions,asked,teach};
}
test('the same names and values at two origins eliminate fixed decisions, without counting the pair as shadows',async()=>{
  const {run,actions,asked}=host();
  const first=await run(a,0,2);
  assert.equal(first.contrast,false);
  const matched=await run(a,2,3);
  assert.deepEqual([matched.contrast,matched.candidates,matched.shadows],[true,1,0]);
  assert.deepEqual(matched.rule,{op:'next',where:{key:'ok',value:true}});
  assert.equal((await run(b,1,2)).shadows,1);
  assert.equal((await run(b,1,2,{tag:'Different'})).shadows,1);
  assert.equal((await run(c,3,5)).stage,'ready');
  for(const start of [0,1])assert.equal((await run(d,start)).source,'local');
  assert.deepEqual(actions.slice(-2),['R1','R3']);
  assert.equal(asked.length,5);
});
test('different tables or labels cannot substitute for a matched contrast',async()=>{
  const {run}=host();
  await run(a,0,2);
  await run(a,2,3,{tag:'New'});
  await run(b,1,2);
  await run(c,3,5);
  const held=await run(d,0,1);
  assert.deepEqual([held.source,held.contrast,held.shadows,held.candidates],['agent',false,0,1]);
  const paired=await run(d,1,3);
  assert.deepEqual([paired.contrast,paired.shadows],[true,0]);
});
test('one repeated table cannot supply both post-contrast checks',async()=>{
  const {run}=host();
  await run(a,0,2);await run(a,2,3);
  await run(d,0,1);
  const held=await run(d,1,3,{tag:'Other'});
  assert.equal(held.shadows,1);
  assert.equal((await run(c,3,5)).stage,'ready');
});
test('no wrapping and no default first item beyond the final eligible row',async()=>{
  const h=host();await h.teach();
  const before=h.actions.length;
  const r=await h.run(d,4);
  assert.deepEqual([r.source,r.accepted,h.actions.length],['agent',false,before]);
});
test('row order, reverse order and score order compete without special labels',async()=>{
  for(const op of ['next','previous','higher','lower']){
    const h=host();
    const data=[40,10,60,30,50,20];
    const targets={
      next:[[0,1],[2,3],[1,2],[3,4]],
      previous:[[1,0],[3,2],[2,1],[4,3]],
      higher:[[1,5],[3,0],[0,4],[4,2]],
      lower:[[0,3],[4,0],[3,5],[5,1]]
    }[op];
    for(const [i,[from,to]] of targets.entries()){
      const values=data.map(n=>n+(i<2?0:i));
      await h.run([values],from,to);
    }
    assert.equal(h.habit.counts().rule.op,op);
    assert.equal(h.habit.counts().stage,'ready',op);
    if(op==='higher'||op==='lower'){
      const r=await h.run([[10,20,20,30]],op==='higher'?0:3);
      assert.deepEqual([r.source,r.accepted],['agent',false]);
    }else{
      assert.equal((await h.run([[9,8,7,5]],2)).source,'local');
      assert.equal(h.actions.at(-1),op==='next'?'R3':'R1');
    }
  }
});
test('journal replay recovers evidence, not old targets. A disputed audit freezes before grant',async()=>{
  const journal={events:[]};
  const first=host(journal);await first.teach();
  assert.equal(JSON.stringify(journal).includes('unchanged'),false);
  const h=host(JSON.parse(JSON.stringify(journal)));
  for(let i=0;i<5;i++)assert.equal((await h.run(d,0,undefined,{tag:'Item'})).source,'local');
  const disputed=await h.run(d,0,3,{tag:'Item'});
  assert.deepEqual([disputed.conflict,disputed.stage,disputed.accepted,h.actions.length],[true,'frozen',false,5]);
  const damaged=JSON.parse(JSON.stringify(journal));delete damaged.events[1].origin;
  await assert.rejects(host(damaged).run(d,0,1),/draft-invalid-history/);
  await assert.rejects(host().run(d,999),/invalid-row-origin/);
});
let chromium;
try{({chromium}=require('playwright'));}catch(e){if(process.env.REPLAY_VIEWER||e.code!=='MODULE_NOT_FOUND')throw e;}
test('relative mode requires a native group. Changing the origin during approval stops local dispatch',
  {skip:!chromium,timeout:15000},async t=>{
    const app=await open(),{page}=app;t.after(()=>app.close());
    const opts={page,discover:true,caption:earliest,reversibleDraft:true,
      relativeChoice:true,decide:()=>'',approve:()=>true};
    await assert.rejects(attachDraftTable(opts),/invalid-relative-choice/);
    const marks=[];
    const adapter=await attachDraftTable({...opts,memory:createDraftMemory(),scope:'one',radioGroup:'mode',
      decide:task=>{
        const i=task.rows.findIndex(r=>r.text===task.previousSelection);
        return task.rows[i+1].text;
      },
      approve:async(task,goal,{mapping})=>{
        assert.equal(task.previousSelection,mapping.previousSelection);
        marks.push(goal.text);
        if(marks.length===5)await page.locator('table input').last().evaluate(x=>x.checked=true);
        return true;
      }});
    t.after(()=>adapter.close());
    await page.evaluate(()=>{window.count=0;document.addEventListener('click',()=>window.count++,true);});
    for(const [i,start] of [0,1,0,2,1].entries()){
      const values=[7,3,5,1].map(n=>n+(i<2?0:i));
      await populate(page,[values,rounds[0][1]]);
      await page.locator('table input').evaluateAll((xs,i)=>xs.forEach((x,j)=>{
        x.type='radio';x.name='mode';x.checked=j===i;
      }),start);
      const r=await adapter.run({instruction:'test',on:true,reuseChoice:true});
      assert.equal(r.status,i===4?'handoff':'changed',JSON.stringify(r));
      if(i===4)assert.equal(r.choice.source,'local');
    }
    assert.equal(await page.evaluate(()=>window.count),4);
  });
