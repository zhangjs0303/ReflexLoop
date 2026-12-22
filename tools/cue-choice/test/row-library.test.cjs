'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createRowLibrary}=require('../row-habit.cjs');

function open(){
  let version=0,allowed=true;
  const teacher=[],reviewed=[];
  const library=createRowLibrary({
    revision:()=>version,
    pilot:{async runPlanned({decide}){
      const goal=await decide({signal:new AbortController().signal});
      return goal?{status:'already',timing:{delivered:true},dispatched:false,goal}:{status:'handoff'};
    }},
    decide(task){
      teacher.push(task.instruction);
      const score=r=>Object.values(r.values)[0];
      return [...task.rows].sort((a,b)=>score(a)-score(b))[task.instruction==='last'?3:0].text;
    },
    approve(task,goal){reviewed.push(goal);return allowed;}
  });
  const run=(instruction,vs=[9,3,5,7],on=true,key='value')=>library.run({
    task:{revision:++version,instruction,on,rows:vs.map((v,i)=>({text:'abcd'[i],values:{[key]:v}}))},
    reuseChoice:true,allowLocal:true});
  async function practice(instruction){
    for(const scores of [[1,2,3,4],[4,3,2,1],[2,1,4,3],[4,3,1,2]])await run(instruction,scores);
  }
  return {run,practice,teacher,reviewed,library,allow:v=>{allowed=v;}};
}
test('task identity includes instruction, requested state and typed columns',async()=>{
  const x=open();
  await x.practice('first');
  assert.equal((await x.run('first')).choice.source,'local');
  assert.equal((await x.run('last')).choice.source,'agent');
  assert.equal((await x.run('first',undefined,false)).choice.source,'agent');
  assert.equal((await x.run('first',undefined,true,'new')).choice.source,'agent');
  assert.equal((await x.run('first')).choice.localSinceAudit,2);
  assert.equal(x.reviewed.length,x.teacher.length+2);
  x.library.close();
  await assert.rejects(x.run('first'),/row-unavailable/);
});
test('switching instructions cannot clear a veto or defer an audit',async()=>{
  const x=open();
  await x.practice('first');
  for(let i=0;i<5;i++){
    assert.equal((await x.run('first')).choice.source,'local');
    await x.run('last');
  }
  assert.equal((await x.run('first')).choice.source,'agent');
  x.allow(false);
  assert.equal((await x.run('first')).choice.stage,'frozen');
  x.allow(true);await x.run('last');
  const again=await x.run('first');
  assert.equal(again.choice.stage,'frozen');
  assert.equal(again.choice.source,'agent');
});
test('a ninth task cannot evict a learned rule or displace a frozen entry',async()=>{
  const x=open();
  await x.practice('first');
  for(let i=1;i<8;i++)await x.run('task '+i);
  await x.practice('overflow');
  const r=await x.run('overflow');
  assert.equal(r.choice.source,'agent');
  assert.equal(r.choice.retained,false);
  assert.equal((await x.run('first')).choice.source,'local');
});
test('a delayed screen read picks the typed memory only after the table is available',async()=>{
  let version=0;
  const lib=createRowLibrary({
    revision:()=>version,approve:()=>true,
    decide:task=>task.rows.find(r=>r.values.n===1)?.text,
    pilot:{async runPlanned({decide}){
      const chosen=await decide({signal:new AbortController().signal});
      return {status:chosen?'already':'handoff',dispatched:false,timing:{delivered:!!chosen}};
    }}
  });
  function run(nums){
    return lib.run({task:{instruction:'smallest',on:true,revision:++version},reuseChoice:true,
      async loadRows(){
        if(!nums)throw Error('sheet failed');
        return nums.map((n,i)=>({text:'abcd'[i],values:{n}}));
      }});
  }
  for(const a of [[1,2,3,4],[4,3,2,1],[2,1,4,3],[4,3,1,2]])await run(a);
  assert.equal((await run([3,2,1,4])).choice.localSinceAudit,1);
  await assert.rejects(run(null),/sheet failed/);
  const other=await run(['2026-01-01','2026-01-02','2026-01-03','2026-01-04']);
  assert.equal(other.choice.source,'agent');
  const again=await run([1,2,4,3]);
  assert.equal(again.choice.source,'local');
  assert.equal(again.choice.localSinceAudit,2);
  lib.close();
});
