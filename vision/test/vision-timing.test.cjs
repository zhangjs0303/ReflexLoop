'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {setImmediate:yieldTurn}=require('node:timers/promises');
const {connectVision,openStoredVision}=require('../index.cjs');
const {draw,click,pairs}=require('./visual-match.test.cjs');

// Use ordinary host callbacks and the existing list images. No synthetic
// model latency, clock mocking or timing assumptions about machine speed.
const scope='private-timing-account',goal='private-preview-goal';
const phases=['captureMs','decisionMs','actMs','reviewMs','localCheckMs','outcomeMs','receiptMs','otherMs'];
const counts=['decisions','reviews','localChecks','outcomeChecks'];
const sum=(rows,key)=>rows.reduce((a,b)=>a+b[key],0);
const approx=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,`${a} differs from ${b}`);
function safe(record){
  assert.doesNotMatch(JSON.stringify(record),/private-|iVBOR|"(?:goal|scope|sessionKey|action|before|after|png|x|y|signal|policyId|memoryDir|version)"\s*:/);
  for(const key of [...phases,...counts]){
    assert.ok(Number.isFinite(record[key])&&record[key]>=0,key);
    if(counts.includes(key))assert.ok(Number.isSafeInteger(record[key]));
  }
}
function inspect(turn,calls){
  const m=turn.timing;
  assert.ok(m&&Object.isFrozen(m));
  assert.ok(Reflect.ownKeys(m).every(k=>typeof k==='string'&&
    (m[k]===null||['number','boolean','string'].includes(typeof m[k]))));
  safe(m);
  for(const key of ['elapsedMs','route','status','pendingHost','attempted'])assert.equal(m[key],turn[key]);
  approx(phases.reduce((total,key)=>total+m[key],0),m.elapsedMs);
  assert.deepEqual(counts.map(k=>m[k]),['decide','review','local','outcome'].map(k=>Number(calls.includes(k))));
  for(const [name,phase] of Object.entries({capture:'captureMs',act:'actMs',decide:'decisionMs',
    review:'reviewMs',local:'localCheckMs',outcome:'outcomeMs',receipt:'receiptMs'})){
    if(!calls.includes(name))assert.equal(m[phase],0,phase);
  }
  if(calls.includes('act')){
    assert.ok(Number.isFinite(m.dispatchMs));
    assert.ok(m.dispatchMs+1e-6>=m.captureMs+m.decisionMs);
    assert.ok(m.dispatchMs+m.actMs+m.reviewMs+m.localCheckMs+m.outcomeMs+m.receiptMs<=m.elapsedMs+1e-6);
  }else assert.equal(m.dispatchMs,null);
  assert.throws(()=>{m.elapsedMs=-1;},TypeError);
  return m;
}
function totals(driver,rows){
  const t=driver.timing();
  assert.ok(Object.isFrozen(t));
  safe(t);
  assert.equal(t.turns,rows.length);
  assert.equal(t.attempts,rows.filter(r=>r.attempted).length);
  assert.equal(t.unsettled,rows.filter(r=>r.pendingHost).length);
  assert.equal(t.selected,rows.filter(r=>r.status==='selected').length);
  assert.equal(t.localCompleted,rows.filter(r=>r.status==='selected'&&r.route==='local').length);
  for(const k of [...phases,...counts])approx(t[k],sum(rows,k));
  approx(t.activeMs,sum(rows,'elapsedMs'));
  for(const k of ['setupMs','closeMs'])assert.ok(Number.isFinite(t[k])&&t[k]>=0,k);
  return t;
}
function fixture(){
  let current,before,after,action,behavior;
  const calls=[];
  function prepare(i,options={}){
    calls.length=0;
    behavior=options;
    const row=pairs[i][0];
    before=draw(i);after=draw(i,row);action=click(row);
    current={version:2*i+1,png:before};
  }
  const host={context:'private-application',sessionKey:'private-window',reversibleSurface:true,
    async capture(){
      const name=calls.includes('act')?'receipt':'capture';
      calls.push(name);
      await behavior[name]?.();
      return current;
    },
    async act(pinned,requested){
      calls.push('act');
      assert.equal(pinned,current);
      assert.deepEqual(requested,action);
      await behavior.act?.();
      return current={version:pinned.version+1,png:after};
    }};
  const vision={
    async decide(req){
      calls.push('decide');
      assert.deepEqual(req,{goal,png:before,width:224,height:384});
      return behavior.decide?behavior.decide():{...action};
    },
    async verify(req){
      calls.push('review');
      assert.deepEqual(req,{goal,after});
      return behavior.review?behavior.review(req):true;
    }};
  function validate({before:a,after:b,action:c,signal,...other}){
    assert.deepEqual([a,b,c],[before,after,action]);
    assert.ok(signal instanceof AbortSignal);
    assert.deepEqual(other,{});
  }
  const cfg={host,vision,goal,measure:true,adaptive:true,
    verifyLocal(req){
      calls.push('local');validate(req);
      return behavior.local?behavior.local(req):true;
    },
    checkOutcome(req){
      calls.push('outcome');validate(req);
      return behavior.outcome?behavior.outcome(req):true;
    }};
  const run=(driver,options={})=>driver.run({scope,...options});
  async function warm(driver){
    const rows=[];
    for(let i=0;i<5;i++){
      prepare(i);
      const r=await run(driver,{allowLocal:true});
      assert.deepEqual([r.status,r.route],['selected','agent']);
      rows.push(inspect(r,calls));
    }
    return rows;
  }
  return {cfg,prepare,run,warm,calls};
}
const slow=['capture','decide','act','review','outcome','receipt'];
const fast=['capture','act','local','outcome','receipt'];

test('measurement is opt-in and the shared business check still runs without timings',async()=>{
  const {cfg,prepare,run,calls}=fixture();
  const {measure,...original}=cfg;
  for(const opts of [original,{...cfg,measure:false}]){
    const driver=connectVision(opts);
    prepare(0);
    const r=await run(driver);
    assert.equal(r.status,'selected');
    assert.deepEqual(calls,slow);
    assert.ok(!Object.hasOwn(r,'timing')&&!Object.hasOwn(driver,'timing'));
  }
  for(const measure of [null,'true',1,{}])assert.throws(()=>connectVision({...cfg,measure}));
  assert.throws(()=>connectVision({...cfg,checkOutcome:true}));
});

test('direct, shadow-only, local and due-audit turns reconcile without counting nested phases twice',async()=>{
  for(const mode of ['direct','shadow','active']){
    const {cfg,prepare,run,calls}=fixture();
    const d=connectVision(mode==='direct'?{...cfg,adaptive:false,direct:true}:{...cfg,auditEvery:2});
    const rows=[];
    totals(d,rows);
    for(let i=0;i<7;i++){
      prepare(i);
      const r=await run(d,mode==='direct'?{}:{allowLocal:mode==='active'});
      const local=mode==='active'&&i===5;
      assert.deepEqual([r.route,r.status],[local?'local':'agent','selected']);
      assert.deepEqual(calls,local?fast:slow);
      if(i===6&&mode==='active')assert.equal(r.audit,true);
      if(i===5&&mode==='shadow')assert.equal(r.eligible,true);
      rows.push(inspect(r,calls));
      totals(d,rows);
    }
  }
});

test('reviewers cannot rewrite evidence for the shared outcome check, learner or next turn',async()=>{
  const {cfg,prepare,run,calls}=fixture();
  const d=connectVision(cfg),rows=[];
  function overwrite({before,after,action}){
    before?.fill(0);
    after.fill(0);
    if(action)action.x=-1;
    return true;
  }
  for(let i=0;i<7;i++){
    // Every reviewer receives a pristine copy. The fixture verifies each
    // receipt before intentionally destroying that reviewer's own copy.
    prepare(i,{review:overwrite,local:overwrite,outcome:overwrite});
    const r=await run(d,{allowLocal:true});
    assert.deepEqual([r.status,r.route],['selected',i<5?'agent':'local']);
    assert.deepEqual(calls,i<5?slow:fast);
    rows.push(inspect(r,calls));
  }
  assert.equal(totals(d,rows).localCompleted,2);
});

test('an absent shared verifier incurs no charge and does not bypass either primary review',async()=>{
  const {cfg,prepare,run,calls}=fixture();
  const d=connectVision({...cfg,checkOutcome:undefined}),rows=[];
  for(let i=0;i<6;i++){
    prepare(i);
    const r=await run(d,{allowLocal:true});
    assert.equal(r.status,'selected');
    assert.deepEqual(calls,(i<5?slow:fast).filter(name=>name!=='outcome'));
    rows.push(inspect(r,calls));
  }
  assert.equal(totals(d,rows).outcomeChecks,0);
});

test('stops, rejected reviews and exceptions preserve the attempted work without counting a completion',async()=>{
  for(const [behavior,expected,attempt] of [
    [{decide:()=>({op:'stop'})},slow.slice(0,2),false],
    [{decide(){throw Error('private-decision');}},slow.slice(0,2),false],
    [{act(){throw Error('private-input');}},slow.slice(0,3),true],
    [{review:()=>false},slow.slice(0,4),true],
    [{outcome:()=>false},slow.slice(0,5),true],
    [{outcome(){throw Error('private-outcome');}},slow.slice(0,5),true],
    [{receipt(){throw Error('private-receipt');}},slow,true]
  ]){
    const {cfg,prepare,run,calls}=fixture();
    const driver=connectVision(cfg);
    prepare(0,behavior);
    const r=await run(driver);
    assert.notEqual(r.status,'selected');
    assert.equal(r.attempted,attempt);
    assert.deepEqual(calls,expected);
    const rows=[inspect(r,calls)];
    if(attempt){
      assert.equal(r.status,'inspect');
      prepare(1);
      const denied=await run(driver);
      assert.equal(denied.status,'handoff');
      assert.deepEqual(calls,[]);
      rows.push(inspect(denied,calls));
    }
    totals(driver,rows);
  }
});

test('an unsuccessful local check or shared outcome cannot fall through to a second click',async()=>{
  for(const reject of ['local','outcome']){
    const {cfg,prepare,run,warm,calls}=fixture();
    const d=connectVision(cfg),rows=await warm(d);
    prepare(5,{[reject]:()=>false});
    const r=await run(d,{allowLocal:true});
    assert.deepEqual([r.route,r.status],['local','inspect']);
    assert.deepEqual(calls,fast.slice(0,reject==='local'?3:4));
    rows.push(inspect(r,calls));
    assert.equal(totals(d,rows).localCompleted,0);
    prepare(6);
    const denied=await run(d,{allowLocal:true});
    assert.deepEqual([denied.status,calls],['handoff',[]]);
    rows.push(inspect(denied,calls));
    totals(d,rows);
  }
});

test('an overdue capture does not backfill timing after a late resolution',async()=>{
  const {cfg,prepare,run,calls}=fixture();
  const d=connectVision(cfg);
  let finish;
  const pending=new Promise(resolve=>{finish=resolve;});
  prepare(0,{capture:()=>pending});
  let m,saved;
  try{
    const r=await run(d,{timeoutMs:100});
    assert.deepEqual([r.reason,r.pendingHost,r.attempted,calls],['timeout',true,false,['capture']]);
    m=inspect(r,calls);
    assert.ok(m.captureMs>0);
    saved=structuredClone([m,totals(d,[m])]);
  }finally{finish();}
  await yieldTurn();
  assert.deepEqual([m,totals(d,[m])],saved);
  assert.deepEqual(calls,['capture']);
});

test('cancelling an in-flight dispatch retains its cost and blocks late review or double accounting',async()=>{
  const {cfg,prepare,run,calls}=fixture();
  const d=connectVision(cfg),ctl=new AbortController();
  let finish,start;
  const pending=new Promise(resolve=>{finish=resolve;});
  const entered=new Promise(resolve=>{start=resolve;});
  prepare(0,{act(){start();return pending;}});
  const task=run(d,{signal:ctl.signal});
  let m,saved;
  try{
    await Promise.race([entered,task.then(()=>assert.fail('no dispatch'))]);
    await assert.rejects(async()=>run(d),/already-running/);
    ctl.abort();
    const r=await task;
    assert.deepEqual([r.status,r.pendingHost,r.attempted,calls],['inspect',true,true,slow.slice(0,3)]);
    m=inspect(r,calls);
    assert.ok(m.actMs>0);
    saved=structuredClone([m,totals(d,[m])]);
  }finally{finish();}
  await yieldTurn();
  assert.deepEqual([m,totals(d,[m])],saved);
  assert.deepEqual(calls,slow.slice(0,3));
});

test('stored drivers time setup and closing separately and never bill recovered agent decisions again',
  {skip:!['linux','darwin'].includes(process.platform)},async t=>{
    const memoryDir=fs.mkdtempSync(path.join(os.tmpdir(),'private-timing-'));
    t.after(()=>fs.rmSync(memoryDir,{recursive:true,force:true}));
    const {cfg,prepare,run,warm,calls}=fixture();
    const memory={scope,memoryDir,policyId:'private-policy',retainScreens:true};
    const a=await openStoredVision({...cfg,memory});
    const old=await warm(a);
    await a.close();
    assert.ok(totals(a,old).closeMs>0);
    const settled=a.timing();
    await a.close();
    assert.deepEqual(a.timing(),settled);
    // Dropping an independent acceptance condition changes the policy.
    // Timing itself must not be treated as an input permission.
    await assert.rejects(openStoredVision({...cfg,memory,checkOutcome:undefined}));
    const observer=await openStoredVision({...cfg,memory,measure:false});
    try{
      assert.equal(observer.resume.turns,5);
      assert.ok(!Object.hasOwn(observer,'timing'));
    }finally{await observer.close();}
    const b=await openStoredVision({...cfg,memory});
    try{
      const rows=[];
      assert.equal(b.resume.turns,5);
      assert.ok(totals(b,rows).setupMs>0);
      for(const i of [4,5]){
        prepare(i);
        const r=await run(b,{allowLocal:true});
        assert.equal(r.status,i===4?'handoff':'selected');
        assert.deepEqual(calls,i===4?['capture']:fast);
        rows.push(inspect(r,calls));
      }
      assert.equal(totals(b,rows).decisions,0);
    }finally{await b.close();}
  });
