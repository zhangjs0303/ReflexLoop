'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {setImmediate:yieldTurn}=require('node:timers/promises');
const {connectVision}=require('../index.cjs');
const {draw,click,pairs}=require('./visual-match.test.cjs');

const scope='private-follow-scope',goal='private-follow-goal';
const approx=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,`${a} differs from ${b}`);
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};

// Only next advances to a fresh task. Capturing again without a notification
// must still see the previous receipt. The model gets no task ID or row hint.
function fixture({direct=false,count=7,grant=()=>!direct,notify=n=>n,reject=-1,stop=-1,onAct}={}){
  const trace=[];
  let i=-1,current,before,after,action;
  const host={context:'private-app',sessionKey:'private-account',reversibleSurface:true,
    capture(){trace.push(current.png===before?'capture':'receipt');return current;},
    async act(pinned,requested,{signal}){
      trace.push('act');
      assert.equal(pinned,current);
      assert.deepEqual(requested,action);
      await onAct?.(signal);
      return current={version:pinned.version+1,png:after};
    }};
  const vision={
    decide(req){
      trace.push('decide');
      assert.deepEqual(req,{goal,png:before,width:224,height:384});
      return i===stop?{op:'stop'}:{...action};
    },
    verify(req){trace.push('review');assert.deepEqual(req,{goal,after});return true;}
  };
  const config={host,goal,vision,direct,adaptive:!direct,measure:true,
    verifyLocal(){trace.push('local');return true;},
    checkOutcome(req){
      trace.push('outcome');
      assert.deepEqual([req.before,req.action,req.after],[before,action,after]);
      return i!==reject;
    }};
  const driver=connectVision(config);
  async function next({signal}){
    trace.push('next');
    assert.ok(signal instanceof AbortSignal&&!signal.aborted);
    if(++i>=count)return null;
    const row=pairs[i][0];
    before=draw(i);after=draw(i,row);action=click(row);
    current={version:2*i+1,png:before};
    return notify({id:'private-row-'+i,version:current.version,allowLocal:grant(i)},i,host);
  }
  const follow=(opts={})=>driver.follow({scope,next,maxSteps:10,timeoutMs:10000,...opts});
  return {driver,config,trace,follow};
}

const slow=['next','capture','decide','act','review','outcome','receipt'];
const fast=['next','capture','act','local','outcome','receipt'];
function reconcile(result){
  const {elapsedMs,activeMs,betweenMs,waitMs,steps}=result;
  for(const n of [elapsedMs,activeMs,betweenMs,waitMs])assert.ok(Number.isFinite(n)&&n>=0);
  approx(activeMs,steps.reduce((s,step)=>s+step.elapsedMs,0));
  approx(elapsedMs,activeMs+betweenMs);
  assert.ok(waitMs<=betweenMs+1e-6);
  const completed=steps.filter(s=>s.status==='selected');
  assert.equal(result.attempts,steps.filter(s=>s.attempted).length);
  assert.equal(result.selected,completed.length);
  assert.equal(result.localCompleted,completed.filter(s=>s.route==='local').length);
  assert.equal(typeof result.pendingHost,'boolean');
  for(const step of steps){
    assert.equal(step.timing.elapsedMs,step.elapsedMs);
    assert.equal(step.timing.route,step.route);
    assert.equal(step.timing.status,step.status);
  }
  assert.doesNotMatch(JSON.stringify(result),/private-|iVBOR|"(?:scope|goal|sessionKey|action|png|signal)"\s*:/);
}

test('one grant per screen, with the same receipt and outcome check for direct, shadow and local turns',async()=>{
  for(const direct of [true,false]){
    // Deny local input on the first eligible screen. Re-enable it on a
    // later screen to check that each notification supplies its own grant.
    const {driver,follow,trace}=fixture({direct,count:8,grant:i=>!direct&&i!==5&&i!==7});
    const r=await follow();
    assert.deepEqual([r.status,r.pendingHost,r.steps.length],['done',false,8]);
    const expected=[];
    r.steps.forEach((step,i)=>{
      const local=!direct&&i===6;
      assert.deepEqual([step.status,step.route,step.attempted],['selected',local?'local':'agent',true]);
      if(!direct&&i===5)assert.equal(step.eligible,true);
      expected.push(...(local?fast:slow));
    });
    assert.deepEqual(trace,[...expected,'next']);
    reconcile(r);
    const totals=driver.timing();
    assert.deepEqual([totals.turns,totals.selected,totals.localCompleted,totals.outcomeChecks],[8,8,direct?0:1,8]);
    approx(totals.activeMs,r.activeMs);
  }
});

test('a limit consumes no extra notification and a new invocation has its own IDs and timing',async()=>{
  const {driver,follow,trace}=fixture({direct:true,count:2,notify:n=>({...n,id:'one'})});
  const a=await follow({maxSteps:1});
  assert.deepEqual([a.status,a.steps.length,trace],['limit',1,slow]);
  const b=await follow();
  assert.deepEqual([b.status,b.steps.length,trace],['done',1,[...slow,...slow,'next']]);
  const c=await follow();
  assert.deepEqual([c.status,c.steps,c.activeMs],['done',[],0]);
  for(const r of [a,b,c])reconcile(r);
  approx(driver.timing().activeMs,a.activeMs+b.activeMs);
});

test('a model stop or failed outcome ends the whole stream without polling, retry or fallback',async()=>{
  for(const direct of [true,false]){
    const reject=direct?1:5;
    const {driver,follow,trace}=fixture({direct,reject});
    const r=await follow(),last=r.steps.at(-1);
    assert.deepEqual([r.status,last.status,last.route],['inspect','inspect',direct?'agent':'local']);
    assert.deepEqual(trace,[...Array(reject).fill(slow).flat(),...(direct?slow:fast).slice(0,-1)]);
    assert.equal(driver.timing().selected,reject);
    reconcile(r);
  }
  const {follow,trace}=fixture({stop:1});
  const r=await follow();
  assert.deepEqual([r.status,r.steps.at(-1).attempted,trace],['stopped',false,[...slow,...slow.slice(0,3)]]);
  reconcile(r);
});

test('duplicate ID, changed host identity and a stale frame never reach a new decision',async()=>{
  for(const alter of [
    n=>({...n,id:'private-row-0'}),
    n=>({...n,version:n.version-2}), // earlier input
    n=>({...n,version:n.version-1}), // earlier receipt
    n=>({...n,version:n.version+1}), // never seen but not the current capture
    (n,host)=>{host.context='other-app';return n;},
    (n,host)=>{host.sessionKey='other-session';return n;}
  ]){
    const {follow,trace}=fixture({notify:(n,i,host)=>i===2?alter(n,host):n});
    const r=await follow();
    assert.equal(r.status,'handoff');
    assert.deepEqual(trace.filter(e=>e!=='capture'),[...slow,...slow,'next'].filter(e=>e!=='capture'));
    reconcile(r);
  }
});

test('malformed notifications cannot be treated as a grant or a clean end of stream',async()=>{
  for(const notify of [
    ()=>undefined,()=>false,()=>({}),n=>({...n,id:''}),n=>({...n,id:1}),n=>({...n,action:click(1)}),
    n=>({id:n.id,allowLocal:true}),n=>({id:n.id,version:n.version}),n=>({...n,allowLocal:1})
  ]){
    const {follow,trace}=fixture({notify});
    const r=await follow();
    assert.equal(r.status,'handoff');
    assert.deepEqual(trace,['next']);
    reconcile(r);
  }
});

test('reject unsafe stream bounds before polling and refuse a local grant on the direct baseline',async()=>{
  const {follow,trace}=fixture({direct:true,grant:()=>true});
  for(const bad of [{scope:''},{next:null},{timeoutMs:0},{maxSteps:0},{maxSteps:1.5},{maxSteps:Infinity}]){
    await assert.rejects(async()=>follow(bad),/invalid-follow-options/);
  }
  assert.deepEqual(trace,[]);
  const r=await follow();
  assert.deepEqual([r.status,trace],['handoff',['next']]);
  reconcile(r);
});

test('aborting a pending notification retains the host lock and discards its late grant',async()=>{
  const {config,driver,follow,trace}=fixture({direct:true});
  const peer=connectVision(config),ctl=new AbortController(),entered=deferred(),release=deferred();
  const task=follow({signal:ctl.signal,next({signal}){entered.resolve(signal);return release.promise;}});
  try{
    const signal=await Promise.race([entered.promise,task.then(()=>assert.fail('no notification'))]);
    const locked=async()=>{
      await assert.rejects(async()=>driver.run({scope}),/already-running/);
      await assert.rejects(async()=>peer.run({scope}),/already-running/);
      await assert.rejects(async()=>follow(),/already-running/);
      assert.throws(()=>driver.forget(),/already-running/);
    };
    await locked();
    ctl.abort();
    const r=await task;
    assert.ok(['handoff','stopped'].includes(r.status));
    assert.deepEqual([signal.aborted,r.pendingHost,r.steps],[true,true,[]]);
    reconcile(r);
    await locked();
  }finally{release.resolve({id:'late',version:1,allowLocal:false});}
  await yieldTurn();
  assert.deepEqual(trace,[]);
  assert.equal((await follow()).status,'handoff');
  assert.deepEqual(trace,[]);
  driver.forget();
  assert.equal((await follow({maxSteps:1})).status,'limit');
});

test('a deadline also covers waiting for the next task and a pre-aborted run never polls',async()=>{
  const {follow,trace}=fixture({direct:true}),release=deferred();
  const pre=await follow({signal:AbortSignal.abort()});
  assert.ok(['handoff','stopped'].includes(pre.status));
  assert.deepEqual([pre.pendingHost,pre.steps,trace],[false,[],[]]);
  reconcile(pre);
  let waiting;
  try{
    const r=await follow({timeoutMs:100,next({signal}){waiting=signal;return release.promise;}});
    assert.ok(['handoff','stopped'].includes(r.status));
    assert.deepEqual([waiting.aborted,r.pendingHost,r.steps],[true,true,[]]);
    reconcile(r);
  }finally{release.resolve(null);}
  await yieldTurn();
  assert.deepEqual(trace,[]);
});

test('cancellation during dispatch keeps the attempted turn and a late receipt cannot resume follow',async()=>{
  const ctl=new AbortController(),entered=deferred(),release=deferred();
  const {driver,follow,trace}=fixture({direct:true,onAct(signal){entered.resolve(signal);return release.promise;}});
  const task=follow({signal:ctl.signal});
  let saved;
  try{
    const signal=await Promise.race([entered.promise,task.then(()=>assert.fail('no dispatch'))]);
    ctl.abort();
    const r=await task;
    assert.deepEqual([signal.aborted,r.status,r.pendingHost,r.steps.length],[true,'inspect',true,1]);
    assert.deepEqual([r.steps[0].attempted,r.steps[0].status,r.steps[0].pendingHost],[true,'inspect',true]);
    reconcile(r);
    saved=driver.timing();
    await assert.rejects(async()=>follow(),/already-running/);
  }finally{release.resolve();}
  await yieldTurn();
  assert.deepEqual(trace,slow.slice(0,4));
  assert.deepEqual(driver.timing(),saved);
});

test('deferred work cannot poll a new item before reset, and input IDs never become agent arguments',async()=>{
  const {follow,trace}=fixture({stop:0});
  assert.equal((await follow()).status,'stopped');
  assert.equal((await follow()).status,'handoff');
  assert.deepEqual(trace,['next','capture','decide']);
});

test('an effect version from a previous item cannot teach a second item or pass independent review',async()=>{
  const {config,follow,trace}=fixture({direct:true,count:3});
  const original=config.host.act;
  let first;
  config.host.act=async(...args)=>{
    const frame=await original(...args);
    if(!first)first=frame.version;
    else frame.version=first;
    return frame;
  };
  const r=await follow();
  assert.deepEqual([r.status,r.attempts,r.selected],['inspect',2,1]);
  assert.deepEqual(trace,[...slow,...slow.slice(0,4)]);
  reconcile(r);
});
