'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createRowHabit}=require('../row-habit.cjs');
const {createSwitchPilot}=require('../switch-pilot.cjs');
const {setup}=require('./transfer-fixture.cjs');
const names=['BASS','LEAD','TONE','WAVE'];
function task(revision,values,labels=names){
  return {revision,instruction:'review the earliest item',on:true,
    rows:values.map((v,i)=>({text:labels[i],values:typeof v==='object'?v:{score:v}}))};
}
const course=[[1,2,3,4],[2,4,6,7],[4,3,2,1],[2,1,3,4],[4,3,1,2]];
function harness(pilot){
  const state={decision:0,inputs:[],approvals:0,revision:0,allow:true};
  // An adapter double to isolate rule induction. Separate tests below run
  // the production goal window, inventory checks, and browser.
  const agent=pilot??{async runPlanned({decide,revision}){
    const goal=await decide({signal:new AbortController().signal});
    if(!goal||revision()<0)return {status:'handoff',dispatched:false};
    state.inputs.push(goal);
    return {status:'changed',timing:{delivered:true},dispatched:true};
  }};
  const habit=createRowHabit({pilot:agent,revision:()=>state.revision,
    decide(t){state.decision++;state.onDecide?.();return state.answer;},
    approve(t,g){state.approvals++;state.onApprove?.(t,g);return state.allow;}});
  const run=(values,index,opts={})=>{
    const t=task(++state.revision,values,opts.labels);state.answer=t.rows[index]?.text;
    return habit.run({task:{...t,...opts.task},reuseChoice:true,allowLocal:true,...opts.run});
  };
  const learn=async()=>{
    for(const row of course)await run(row,row.indexOf(Math.min(...row)));
    assert.equal(habit.counts().stage,'ready');
  };
  return {habit,state,run,learn};
}
test('same name and slot stay ambiguous until contradicted, then two independent shadows',async()=>{
  const {run,state}=harness();
  const got=[];
  for(const row of course){
    const {choice:c}=await run(row,row.indexOf(1)===-1?0:row.indexOf(1));
    got.push([c.source,c.candidates,c.shadows]);
  }
  assert.deepEqual(got,[['agent',3,0],['agent',3,0],['agent',1,0],['agent',1,1],['agent',1,2]]);
  const result=await run([5,6,4],undefined,{labels:['New','Other','Third']});
  assert.equal(result.choice.source,'local');
  assert.deepEqual(state.inputs.at(-1),{text:'Third',on:true});
  assert.equal(state.decision,5);assert.equal(state.approvals,6);
  assert.equal(result.choice.verified,5);
  assert.equal((await run([1,2,3],0,{run:{reuseChoice:false}})).choice.source,'agent');
});
test('repeated revision changes, repeated rows and changed labels alone do not count as varied checks',async()=>{
  const {run}=harness();
  await run(course[0],0);await run(course[2],3);
  for(const labels of [names,['X','Y','Z','W']]){
    const r=await run(course[2],3,{labels});assert.equal(r.choice.shadows,0);
  }
  await run(course[3],1);
  assert.equal((await run([3,1,5,6],1)).choice.shadows,1);
  assert.equal((await run(course[4],2)).choice.stage,'ready');
});
test('tied dates require the agent even after a unique winner was learned',async()=>{
  const {run,state}=harness();
  const dates=days=>days.map(d=>({date:'2024-02-'+String(d).padStart(2,'0')}));
  for(const row of course)await run(dates(row),row.indexOf(Math.min(...row)));
  assert.equal((await run(dates([29,8,8,12]),2)).choice.source,'agent');
  assert.equal(state.inputs.at(-1).text,names[2]);
  await assert.rejects(run([{date:'2025-02-29'},{date:'2024-02-29'}],0),/invalid-row-task/);
});
test('learn a filtered maximum from changes in eligibility and ordering',async()=>{
  const {run,state}=harness();
  const pack=(values,flags)=>values.map((n,i)=>({size:n,available:flags[i]===1}));
  const rows=[
    [[9,6,4,3],[0,1,1,0],1],[[3,2,8,4],[1,0,0,1],3],
    [[6,8,4,7],[1,0,1,0],0],[[1,3,4,7],[0,1,1,0],2]];
  for(const [v,f,i] of rows)await run(pack(v,f),i);
  const r=await run(pack([10,5,7,8],[0,1,0,1]),undefined);
  assert.equal(r.choice.source,'local');assert.equal(state.inputs.at(-1).text,names[3]);
  assert.equal((await run(pack([2,8,4,7],[0,0,0,0]),0)).choice.source,'agent');
});
test('a unique flag can select a row without any ordering field',async()=>{
  const {run,state}=harness();
  const flags=i=>names.map((_,j)=>({requested:i===j}));
  for(const i of [0,2,3,1])await run(flags(i),i);
  assert.equal((await run(flags(2),undefined)).choice.source,'local');
  assert.equal(state.inputs.at(-1).text,names[2]);
});
test('numeric fields that always agree remain competing hypotheses',async()=>{
  const {run}=harness();
  for(const row of course){
    const {choice:c}=await run(row.map(v=>({x:v,y:v+1})),row.indexOf(Math.min(...row)));
    assert.ok(c.candidates>=2);assert.equal(c.source,'agent');
  }
  const r=await run([{x:2,y:1},{x:1,y:2}],1);
  assert.equal(r.choice.source,'agent');assert.equal(r.choice.candidates,1);
  assert.equal(r.choice.shadows,0);
});
test('forced audit cannot teach itself and a contradictory teacher freezes reuse',async()=>{
  const {run,learn,state}=harness();await learn();
  for(let i=0;i<5;i++)assert.equal((await run([1,2,3,4],0)).choice.source,'local');
  const r=await run([1,2,3,4],2);
  assert.equal(r.choice.source,'agent');assert.equal(r.choice.stage,'frozen');
  assert.equal(state.inputs.at(-1).text,'TONE');
  assert.equal((await run(course[0],0)).choice.source,'agent');
});
test('schema, requested polarity or a one-word instruction change require fresh decisions',async()=>{
  for(const patch of [{instruction:'review the latest item'},{on:false},{rows:names.map((text,i)=>({text,values:{order:i}}))}]){
    const {run,learn}=harness();await learn();
    const r=await run(course[0],3,{task:patch});
    assert.equal(r.choice.source,'agent');assert.equal(r.choice.verified,1);
  }
});
test('reject inconsistent, accessor-backed and ambiguous input without asking a teacher',async()=>{
  const {run,state,habit}=harness();
  let called=false;
  for(const values of [[1,'2026-01-01'],[1.5,2],[{x:1},{y:2}],[{get x(){called=true;return 1;}},{x:1}]]){
    await assert.rejects(run(values,0),/invalid-row-task/);
  }
  await assert.rejects(run([1,2],1,{labels:['BASS','ＢＡＳＳ']}),/invalid-row-task/);
  assert.equal(called,false);assert.equal(state.decision,0);
  habit.close();await assert.rejects(run([1,2],0),/row-unavailable/);
});
function pixels(t){
  const x=setup(t,{build(opts,s){
    delete opts.surfaceKey;s.visit=1;
    return createSwitchPilot({...opts,watchVisit:()=>s.visit});
  }});
  return {...x,...harness(x.pilot)};
}
test('production pilot vetoes a partial set before even the first state read',async t=>{
  const {run,s}=pixels(t);
  const r=await run([1,2,3],0);
  assert.equal(r.reason,'goal-inventory-mismatch');assert.equal(r.choice.verified,0);
  assert.equal(s.reads,0);assert.equal(s.clicks.length,0);
});
test('a stale approval cannot dispatch or count toward learning',async t=>{
  const {run,s,state}=pixels(t);
  state.onApprove=()=>{state.revision++;};
  const r=await run(course[0],0);
  assert.equal(r.reason,'goal-version-changed');assert.equal(r.choice.verified,0);
  assert.equal(s.clicks.length,0);
});
test('local prediction refused by the owner halts before input with no automatic second opinion',async t=>{
  const {learn,state,run,s,teach}=pixels(t);await teach();await learn();
  const clicks=s.clicks.length;
  state.allow=false;
  const r=await run([4,3,1,2],2);
  assert.equal(r.choice.veto,true);assert.equal(r.choice.stage,'frozen');
  assert.equal(r.choice.source,'local');assert.equal(s.clicks.length,clicks);
  assert.equal(state.decision,5);
});
let chromium;
try{({chromium}=require('playwright'));}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}
test('new preview labels can skip both decisions, then reverse the instruction independently',
  {skip:!chromium,timeout:30000},async()=>{
    const r=await require('../row-practice.cjs').practice();
    assert.deepEqual(r.entries.map(e=>[e.decisions,e.reads]),[[1,2],[1,2],[1,2],[1,2],[1,0],[0,0],[0,0],[1,0]]);
    assert.equal(r.approvals,8);assert.ok(r.entries.every(e=>e.correct));
  });
test('a previous training input cannot later become a fresh shadow',async()=>{
  const {run}=harness();
  for(const v of course.slice(0,3))await run(v,v.indexOf(Math.min(...v)));
  const r=await run(course[0],0);
  assert.equal(r.choice.shadows,0);
  assert.deepEqual(r.choice.rule,{op:'min',key:'score'});
});
test('a revision already stale on entry cannot reserve a decision or a mouse event',async t=>{
  const {run,state,s}=pixels(t);
  const r=await run(course[0],0,{task:{revision:0}});
  assert.equal(r.status,'handoff');assert.equal(state.decision,0);
  assert.equal(s.clicks.length,0);assert.equal(r.choice.verified,0);
});
test('even a visually trained local operation cannot use an incomplete table',async t=>{
  const {learn,run,s,teach}=pixels(t);
  await teach();await learn();
  const n=s.clicks.length;
  const r=await run([1,2,3],0);
  assert.equal(r.reason,'goal-inventory-mismatch');
  assert.equal(r.choice.accepted,false);assert.equal(r.choice.shadows,0);
  assert.equal(s.clicks.length,n);
});
