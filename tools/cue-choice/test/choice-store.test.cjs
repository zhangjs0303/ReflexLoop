'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const os=require('node:os'),fs=require('node:fs'),path=require('node:path');
const {createRowLibrary}=require('../row-habit.cjs');
const {checkout,eraseChoices}=require('../choice-store.cjs');
const {openJournalVault}=require('../sdk.cjs');
const posix={skip:!['darwin','linux'].includes(process.platform)};
function temp(t){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'rl-votes-'));
  t.after(()=>fs.rmSync(directory,{force:true,recursive:true}));
  return {directory,domain:'review-tenant-private',retainEvidence:true};
}
function read(opt){
  const vault=openJournalVault(path.join(opt.directory,'.reflexloop-choices'));
  try{return vault.read();}finally{vault.close();}
}
const instruction='review the least expensive entry';
const names=['Office West','Office East','Office North','Office South'];
const examples=[[1,2,3,4],[2,4,6,7],[4,3,2,1],[2,1,3,4],[4,3,1,2]];
function start(opt,scope='private-account'){
  const store=checkout(opt,scope);
  const actions=[],approved=[],asked=[];
  let revision=0,wrong=false;
  const pilot={async runPlanned({decide}){
    const goal=await decide({signal:new AbortController().signal});
    if(!goal)return {status:'handoff',dispatched:false};
    actions.push(goal);
    return {status:'changed',dispatched:true,timing:{delivered:true}};
  }};
  const habit=createRowLibrary({pilot,revision:()=>revision,
    decide:t=>{
      asked.push(t);
      const sorted=t.rows.slice().sort((a,b)=>a.values.Price-b.values.Price);
      return (wrong?sorted.at(-1):sorted[0]).text;
    },approve:(_,g)=>{approved.push(g);return true;}},store);
  async function run(values,opts={}){
    wrong=opts.wrong;
    const task={revision:++revision,on:true,instruction,
      rows:values.map((Price,i)=>({text:names[i],values:{Price}})),...opts.task};
    return (await habit.run({task,reuseChoice:true})).choice;
  }
  return {run,actions,approved,asked,store,save:()=>store.save()};
}
async function train(opt){
  const a=start(opt);
  for(const example of examples)await a.run(example);
  a.save();
}
test('choice evidence survives restart without retaining plaintext values, answers or pixels',posix,async t=>{
  const opt=temp(t);await train(opt);
  const old=read(opt);
  const encoded=JSON.stringify(old);
  for(const text of [instruction,opt.domain,'private-account','Price',...names])assert(!encoded.includes(text));
  assert.equal(old.items.length,1);
  for(const event of old.items[0].events)assert.deepEqual(Object.keys(event).sort(),['input','name','slot','votes']);
  const b=start(opt);
  assert.deepEqual(read(opt).items,[]);
  const repeat=await b.run(examples[1]);
  assert.deepEqual([repeat.stage,repeat.source,repeat.rechecking],['recheck','agent',true]);
  const first=await b.run([8,5,2,13]);
  assert.deepEqual([first.stage,first.source,first.rechecking],['ready','agent',true]);
  assert.equal((await b.run([7,1,3,8])).source,'local');
  assert.equal(b.actions.at(-1).text,names[1]);
  const reversal=await b.run([7,1,3,8],{task:{instruction:'different task'}});
  assert.deepEqual([reversal.source,reversal.rechecking],['agent',false]);
  assert.equal((await b.run([8,1,2,9])).source,'local');
  b.save();
  assert.equal(read(opt).items.length,2);
  const c=start(opt);
  assert.equal((await c.run([70,61,34,25])).rechecking,true);
  assert.equal((await c.run([3,2,1,6])).source,'local');
});
test('restart disagreement freezes before approval or input, including a prior matching label',posix,async t=>{
  const opt=temp(t);await train(opt);
  const b=start(opt);
  const r=await b.run([12,11,10,9],{wrong:true});
  assert.deepEqual([r.source,r.conflict,r.veto,r.stage,r.accepted],['agent',true,true,'frozen',false]);
  assert.deepEqual([b.approved,b.actions],[[],[]]);
  assert.equal((await b.run(examples[0])).stage,'frozen');
});
test('owner mismatch preserves record, interrupted checkout loses reuse, stale writer cannot publish',posix,async t=>{
  const opt=temp(t);await train(opt);
  const record=read(opt);
  assert.throws(()=>start(opt,'another-account'),/choice-domain-mismatch/);
  assert.throws(()=>start({...opt,domain:'different'}),/choice-domain-mismatch/);
  assert.deepEqual(read(opt),record);
  const a=start(opt);
  const b=start(opt);
  assert.throws(()=>a.save(),/choice-checkout-lost/);
  assert.equal((await b.run([4,5,9,7])).verified,1);
  b.save();
  assert.throws(()=>eraseChoices({...opt,domain:'different'}),/vault-invalid/);
  eraseChoices(opt);
  assert.equal(read(opt),null);
});
test('retention is measured from first creation, even after an accepted fresh check',posix,async t=>{
  const opt={...temp(t),retentionMs:1000};
  let now=1234000;
  t.mock.method(Date,'now',()=>now);
  await train(opt);
  now+=900;
  const b=start(opt);
  assert.equal((await b.run([8,5,1,6])).rechecking,true);
  b.save();
  now+=101;
  const c=start(opt);
  assert.equal((await c.run([1,2,3,4])).verified,1);
  now+=1001;
  await assert.rejects(c.run([6,5,1,3]),/choice-history-expired/);
  assert.equal(c.actions.length,1);
});
test('evidence retention is explicit and cannot be enabled using indicator permission',posix,t=>{
  const opt=temp(t);
  for(const bad of [{retainEvidence:false},{retainEvidence:1},{retainCrops:true},{domain:''},{directory:'relative'}])
    assert.throws(()=>start({...opt,...bad}),/invalid-choice-options/);
  assert.deepEqual(fs.readdirSync(opt.directory),[]);
});
test('five local uses trigger a live audit and a disagreement vetoes the sixth',posix,async t=>{
  const a=start(temp(t));
  for(const values of examples)await a.run(values);
  for(let i=0;i<5;i++)assert.equal((await a.run([50,i,60,70])).source,'local');
  const audit=await a.run([9,3,4,1],{wrong:true});
  assert.deepEqual([audit.source,audit.conflict,audit.stage],['agent',true,'frozen']);
  assert.equal(a.actions.length,10);
});
test('same instruction on a different typed column cannot reuse the old program',posix,async t=>{
  const opt=temp(t);await train(opt);
  const b=start(opt);
  const rows=names.map((text,i)=>({text,values:{Price:'2026-01-0'+(i+1)}}));
  const r=await b.run([],{task:{rows}});
  assert.deepEqual([r.source,r.rechecking,r.verified],['agent',false,1]);
  assert.equal((await b.run([2,5,7,8])).rechecking,true);
});
