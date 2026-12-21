'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {performance}=require('node:perf_hooks');
const {setImmediate:nextTurn}=require('node:timers/promises');
const {createVisionRouter}=require('../index.cjs');
const {draw,click,pairs}=require('./visual-match.test.cjs');

// A busy callback can cross a deadline before JavaScript delivers a timer.
// Advance the monotonic clock and deliver due timers independently. Keep the
// same clock for the gate, the router and all metered phases.
function clock(t){
  function replace(object,key,value){
    const descriptor=Object.getOwnPropertyDescriptor(object,key);
    Object.defineProperty(object,key,{value,writable:true,configurable:true});
    t.after(()=>{if(descriptor)Object.defineProperty(object,key,descriptor);else delete object[key];});
  }
  let now=1234;
  const timers=new Set();
  replace(performance,'now',()=>now);
  replace(globalThis,'setTimeout',(fn,ms,...args)=>{
    const timer={at:now+ms,fire:()=>fn(...args),unref(){return this;}};
    timers.add(timer);
    return timer;
  });
  replace(globalThis,'clearTimeout',timer=>timers.delete(timer));
  return {
    advance(ms){now+=ms;},
    tick(ms){
      now+=ms;
      const due=[...timers].filter(v=>v.at<=now).sort((a,b)=>a.at-b.at);
      for(const timer of due)if(timers.delete(timer))timer.fire();
    }
  };
}
const goal='match upper symbol',scope='offline-window';
const budget={dispatchWithinMs:10,timeoutMs:1000};
const dispatch=(committedMs,expired=false)=>({limitMs:10,committedMs,expired});
function pending(){
  let release;
  const waiting=new Promise(resolve=>{release=resolve;});
  return {release,waiting};
}
function fixture(options={}){
  let frame,version=0,expected;
  const calls=[],clicks=[],hooks={};
  function present(i,allowLocal=true){
    const row=pairs[i][0];
    expected={action:click(row),after:draw(i,row)};
    frame={png:draw(i),version:++version};
    return {goal,notice:{id:'item-'+version,version,allowLocal}};
  }
  const host={context:'preview',sessionKey:'session',reversibleSurface:true,guardedInput:true,
    capture(){
      calls.push('capture');
      hooks.capture?.();
      return frame;
    },
    async act(pin,action,{signal,commit}){
      calls.push('act');
      const effect=()=>{
        assert.equal(frame,pin);
        assert.deepEqual(action,expected.action);
        clicks.push(action);
        return frame={version:++version,png:expected.after};
      };
      if(hooks.act)return hooks.act({signal,commit,effect});
      if(commit)assert.equal(commit(),true);
      return effect();
    }};
  const vision={
    async decide({png},{signal}){
      calls.push('decide');
      assert.ok(png.equals(frame.png));
      await hooks.decide?.(signal);
      return {...expected.action};
    },
    async verify(view,{signal}){
      calls.push('verify');
      assert.deepEqual(view,{goal,after:expected.after});
      return hooks.verify?hooks.verify(signal):true;
    }};
  const router=createVisionRouter({host,vision,review:'agent',measure:true,...options});
  const run=(extra={})=>router.run({scope,goal,...budget,...extra});
  const follow=(next,extra={})=>router.follow({scope,next,maxSteps:16,...budget,...extra});
  async function warm(){
    for(let i=0;i<5;i++){
      present(i,false);
      const r=await run();
      assert.deepEqual([r.status,r.route],['selected','agent']);
    }
    calls.length=clicks.length=0;
  }
  return {host,router,hooks,calls,clicks,present,run,follow,warm};
}

test('invalid input budgets and unguarded hosts fail synchronously before observation',async()=>{
  const {router,present,host,calls,run,follow}=fixture();
  present(0);
  for(const dispatchWithinMs of [-1,0,1.2,1800001,Infinity,NaN,null,false,'10',{}]){
    assert.throws(()=>run({dispatchWithinMs}));
    assert.throws(()=>follow(assert.fail,{dispatchWithinMs}));
  }
  for(const value of [undefined,false,'true',1]){
    host.guardedInput=value;
    assert.throws(()=>run());
    assert.throws(()=>follow(assert.fail));
  }
  assert.deepEqual(calls,[]);
  const legacy=await router.run({scope,goal});
  assert.equal(legacy.status,'selected');
  assert.equal(Object.hasOwn(legacy,'dispatch'),false);
});

test('capture and decision use one window, with expiry at the exact boundary',async t=>{
  const {advance}=clock(t);
  for(const capture of [3,10]){
    const {run,present,hooks,clicks,calls,router}=fixture();
    present(0);
    hooks.capture=()=>advance(capture);
    hooks.decide=()=>advance(10-capture);
    const turn=await run();
    assert.deepEqual([turn.status,turn.reason,turn.attempted],['handoff','dispatch-expired',false]);
    assert.deepEqual(turn.dispatch,dispatch(null,true));
    assert.deepEqual(calls,capture===10?['capture']:['capture','decide']);
    assert.equal(clicks.length,0);
    assert.equal(router.routing().waitingGoals,0);
    assert.equal(router.timing().selected,0);
  }
});

test('commit measures the final host check and stays single use after the window closes',async t=>{
  const {advance,tick}=clock(t);
  for(const limit of [1,10,1800000]){
    const {run,present,hooks,clicks}=fixture({measure:false});
    present(0);
    let used;
    hooks.act=({commit,effect})=>{
      used=commit;
      advance(limit-1);
      assert.equal(commit(),true);
      const after=effect();
      if(limit<1800000)tick(1);
      return after;
    };
    const turn=await run({dispatchWithinMs:limit,timeoutMs:1800000});
    assert.deepEqual([turn.status,clicks.length],['selected',1]);
    assert.deepEqual(turn.dispatch,{limitMs:limit,committedMs:limit-1,expired:false});
    assert.equal(turn.timing,undefined);
    assert.throws(()=>used());
  }
});

test('an input grant is checked in act, even for an already learned choice',async t=>{
  const {advance}=clock(t);
  for(const local of [false,true]){
    const {warm,present,hooks,run,router,clicks,calls}=fixture();
    if(local)await warm();
    present(5);
    let denied=false;
    hooks.act=({commit,effect})=>{
      advance(10);
      try{commit();}catch(error){denied=true;throw error;}
      return effect();
    };
    const turn=await run({allowLocal:true});
    assert.equal(denied,true);
    assert.deepEqual([turn.status,turn.reason,turn.attempted],['handoff','dispatch-expired',true]);
    assert.deepEqual(turn.dispatch,dispatch(null,true));
    assert.deepEqual(calls,local?['capture','act']:['capture','decide','act']);
    assert.deepEqual([clicks.length,turn.timing.reviews,router.timing().localCompleted],[0,0,0]);
    assert.equal(router.timing().selected,local?5:0);
  }
});

test('waiting for next and previous reviews do not use a future dispatch budget',async t=>{
  const {advance,tick}=clock(t);
  const {warm,present,hooks,follow,clicks}=fixture();
  await warm();
  let reads=0,verified=0;
  hooks.capture=()=>advance(2);
  hooks.act=({commit,effect})=>{
    advance(7);
    assert.equal(commit(),true);
    return effect();
  };
  hooks.verify=signal=>{
    tick(75);
    assert.equal(signal.aborted,false);
    verified++;
    return true;
  };
  const result=await follow(()=>{
    assert.equal(reads,verified);
    tick(50);
    return reads===2?null:present(5+reads++);
  });
  assert.deepEqual([result.status,verified,clicks.length,result.localCompleted],['done',2,2,2]);
  for(const turn of result.steps){
    assert.deepEqual(turn.dispatch,dispatch(9));
    assert.equal(turn.timing.reviews,1);
    assert.equal(turn.timing.decisionMs,0);
    assert.ok(turn.elapsedMs>10);
  }
});

test('a stalled decision expires without a click, a future read or a late teaching credit',async t=>{
  const {tick}=clock(t),hold=pending();
  const {present,hooks,follow,router,calls,clicks,run}=fixture();
  let reads=0,received;
  hooks.decide=signal=>{received=signal;return hold.waiting;};
  const work=follow(()=>++reads===1?present(0):null);
  try{
    await nextTurn();
    assert.deepEqual(calls,['capture','decide']);
    tick(10);
    const result=await Promise.race([work,nextTurn().then(()=>assert.fail('still waiting for the agent'))]);
    assert.deepEqual([result.status,result.reason,reads],['handoff','dispatch-expired',1]);
    assert.deepEqual(result.steps[0].dispatch,dispatch(null,true));
    assert.equal(result.pendingHost,true);
    assert.equal(received.aborted,true);
    assert.throws(()=>router.forget(),/already-running/);
    await assert.rejects(async()=>run(),/already-running/);
  }finally{hold.release();}
  await nextTurn();
  assert.deepEqual(calls,['capture','decide']);
  assert.deepEqual([reads,clicks.length,router.routing().waitingGoals],[1,0,0]);
  assert.equal((await run()).reason,'needs-reset');
});

test('cancellation or expiry in act revokes a captured commit even if host work continues',async t=>{
  const {tick}=clock(t);
  for(const expired of [false,true]){
    const {present,hooks,run,router,clicks}=fixture();
    const ctl=new AbortController(),hold=pending();
    let grant,entered=false;
    hooks.act=async({commit,effect})=>{
      entered=true;
      grant=commit;
      await hold.waiting;
      commit();
      return effect();
    };
    present(0);
    const work=run({signal:ctl.signal});
    try{
      await nextTurn();
      assert.equal(entered,true);
      if(expired)tick(10);else ctl.abort();
      const turn=await Promise.race([work,nextTurn().then(()=>assert.fail('did not cancel'))]);
      assert.deepEqual([turn.reason,turn.pendingHost],[expired?'dispatch-expired':'aborted',true]);
      assert.deepEqual(turn.dispatch,dispatch(null,expired));
      assert.throws(()=>router.forget(),/already-running/);
      assert.throws(()=>grant());
    }finally{hold.release();}
    await nextTurn();
    assert.equal(clicks.length,0);
    assert.equal((await run()).reason,'needs-reset');
    router.forget();
    assert.throws(()=>grant());
  }
});

test('an unguarded result cannot earn a receipt; retained callbacks never authorize another click',async t=>{
  clock(t);
  const {present,hooks,run,calls,router}=fixture();
  let saved;
  hooks.act=({commit,effect})=>{saved=commit;return effect();};
  present(0);
  const turn=await run();
  assert.deepEqual([turn.status,turn.attempted],['inspect',true]);
  assert.deepEqual(turn.dispatch,dispatch(null));
  assert.deepEqual(calls,['capture','decide','act']);
  assert.equal(router.routing().waitingGoals,0);
  assert.throws(()=>saved());
  assert.equal((await run()).reason,'needs-reset');
});

test('a second commit inside the host invalidates the receipt even if the host catches the error',async t=>{
  clock(t);
  const {present,hooks,run,clicks,calls,router}=fixture();
  let denied=false;
  hooks.act=({commit,effect})=>{
    assert.equal(commit(),true);
    const result=effect();
    try{commit();}catch{denied=true;}
    return result;
  };
  present(0);
  const turn=await run();
  assert.ok(denied);
  assert.deepEqual([turn.status,turn.dispatch,clicks.length],['inspect',dispatch(0),1]);
  assert.deepEqual(calls,['capture','decide','act']);
  assert.equal(router.routing().waitingGoals,0);
  assert.equal((await run()).reason,'needs-reset');
});

test('a change of session, permission or pinned image invalidates an unspent commit',async t=>{
  clock(t);
  for(const change of ['session','permission','version','pixels']){
    const {present,host,hooks,run,clicks,router}=fixture();
    const act=host.act;
    host.act=(pin,...args)=>{
      if(change==='session')host.sessionKey='other-session';
      if(change==='permission')host.guardedInput=false;
      if(change==='version')pin.version++;
      if(change==='pixels')pin.png=draw(1);
      return act(pin,...args);
    };
    let denied=false;
    hooks.act=({commit,effect})=>{
      try{commit();}catch(error){denied=true;throw error;}
      return effect();
    };
    present(0);
    const turn=await run();
    assert.equal(denied,true,change);
    assert.deepEqual([turn.dispatch,clicks.length,router.timing().selected],[dispatch(null),0,0]);
    assert.equal(router.counts().reviews,0);
  }
});

test('an earlier or equal overall deadline wins over the input deadline',async t=>{
  const {advance}=clock(t);
  for(const timeoutMs of [7,10]){
    const {present,hooks,run,clicks}=fixture({direct:true});
    hooks.decide=()=>advance(timeoutMs);
    present(0);
    const turn=await run({timeoutMs});
    assert.deepEqual([turn.reason,turn.dispatch,turn.attempted,clicks.length],
      ['timeout',dispatch(null),false,0]);
  }
});

test('the overall timeout still interrupts post-commit review and retains the input lock',async t=>{
  const {advance,tick}=clock(t),hold=pending();
  const {present,hooks,run,router,calls,clicks}=fixture();
  hooks.decide=()=>advance(6);
  hooks.verify=()=>hold.waiting;
  present(0);
  const work=run({timeoutMs:50});
  try{
    await nextTurn();
    assert.deepEqual(calls,['capture','decide','act','verify']);
    tick(44);
    const turn=await Promise.race([work,nextTurn().then(()=>assert.fail('missing total timeout'))]);
    assert.deepEqual([turn.status,turn.reason,turn.pendingHost],['inspect','timeout',true]);
    assert.deepEqual(turn.dispatch,dispatch(6));
    await assert.rejects(async()=>run(),/already-running/);
  }finally{hold.release(true);}
  await nextTurn();
  assert.equal(clicks.length,1);
  assert.equal(router.timing().selected,0);
  assert.equal((await run()).reason,'needs-reset');
});
