'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {setImmediate:yieldTurn}=require('node:timers/promises');
const {createVisionRouter}=require('../index.cjs');
const {draw,click,pairs}=require('./visual-match.test.cjs');

// These two host instructions differ by a single letter. Every pair gets
// identical pixels but the targets lie in different rows of that same image.
const first='private-pick-A',second='private-pick-a',third='private-new-task';
const scope='private-account';
const agent=['capture','decide','act','review','outcome','receipt'];
const local=['capture','act','local','outcome','receipt'];
function anonymous(...records){
  assert.doesNotMatch(JSON.stringify(records),
    /private-|iVBOR|"(?:goal|scope|sessionKey|policyId|png|action|before|after|signal)"\s*:/);
}
function fixture(options={}){
  const history=[],pressed=[];
  let serial=0,view,current,calls;
  function present(goal,i,opts={}){
    const row=pairs[i][goal===second?1:0];
    view={goal,before:draw(i),after:draw(i,row),action:click(row),...opts};
    current={png:view.before,version:++serial};
    calls=[];
    history.push(calls);
    return {goal,notice:{id:'private-row-'+serial,version:serial,allowLocal:opts.grant??true}};
  }
  const host={context:'private-app',sessionKey:'private-window',reversibleSurface:true,
    capture(){calls.push(current.png===view.before?'capture':'receipt');return current;},
    act(pinned,action){
      calls.push('act');
      pressed.push({...action});
      assert.equal(pinned,current);
      assert.deepEqual(action,view.action);
      return current={png:view.after,version:++serial};
    }};
  const vision={
    decide(req,{signal}){
      calls.push('decide');
      assert.deepEqual(req,{goal:view.goal,png:view.before,width:224,height:384});
      if(view.decide)return view.decide(signal);
      return {...view.action};
    },
    verify(req){
      calls.push('review');
      assert.deepEqual(req,{goal:view.goal,after:view.after});
      return view.reject!=='review';
    }};
  function check({signal,...req},stage){
    calls.push(stage);
    assert.ok(signal instanceof AbortSignal);
    const {goal,before,after,action}=view;
    assert.deepEqual(req,{goal,before,after,action});
    return view.reject!==stage;
  }
  const driver=createVisionRouter({host,vision,verifyLocal:req=>check(req,'local'),
    checkOutcome:req=>check(req,'outcome'),capacity:2,measure:true,...options});
  async function select(goal,i,route='agent',options={allowLocal:true}){
    present(goal,i);
    const r=await driver.run({scope,goal,...options});
    assert.deepEqual([r.status,r.route,r.attempted],['selected',route,true]);
    assert.deepEqual(calls,route==='agent'?agent:local);
    anonymous(r,driver.counts(),driver.timing(),driver.routing());
    return r;
  }
  async function warm(goal){
    for(let i=0;i<5;i++)await select(goal,i,'agent',{allowLocal:false});
  }
  const follow=(next,opts={})=>driver.follow({scope,next,maxSteps:20,timeoutMs:10000,...opts});
  return {host,driver,history,pressed,present,select,warm,follow};
}

test('two exact goals learn opposite rows from identical pictures, without extra calls for replay',async()=>{
  const {driver,select,pressed}=fixture();
  for(let i=0;i<6;i++){
    const route=i===5?'local':'agent';
    for(const goal of [first,second]){
      const r=await select(goal,i,route,{allowLocal:i===5});
      assert.equal(r.direct,i===0?true:undefined);
    }
    assert.deepEqual(pressed.slice(-2),pairs[i].map(click));
    const s=driver.routing();
    assert.deepEqual([s.waitingGoals,s.activeGoals,s.promotions],i===0?[2,0,0]:[0,2,2]);
    assert.equal(s.retainedSeedBytes>0,i===0);
  }
  const t=driver.timing();
  assert.deepEqual([t.turns,t.attempts,t.selected,t.localCompleted],[12,12,12,2]);
  assert.deepEqual([t.decisions,t.reviews,t.localChecks,t.outcomeChecks],[10,10,2,12]);
  const c=driver.counts();
  assert.deepEqual([c.decisions,c.reviews,c.localChecks],[10,10,2]);
});

test('the second goal alone can earn a fifth-screen local action when permitted throughout',async()=>{
  const {driver,select,pressed}=fixture();
  for(let i=0;i<4;i++)await select(second,i);
  const hit=await select(second,4,'local');
  assert.equal(hit.eligible,true);
  assert.deepEqual(pressed.at(-1),click(pairs[4][1]));
  assert.equal(driver.timing().decisions,4);
});

test('inexpensive agent decisions stay direct beyond the normal promotion threshold',async()=>{
  const {driver,select}=fixture({minAgentMs:60000});
  for(let i=0;i<7;i++)assert.equal((await select(first,i)).direct,true);
  const t=driver.timing();
  assert.deepEqual([t.decisions,t.reviews,t.localCompleted],[7,7,0]);
  const s=driver.routing();
  assert.deepEqual([s.waitingGoals,s.activeGoals,s.retainedSeedBytes,s.bypassed],[0,0,0,7]);
});

test('follow uses each host goal and one-screen permission, including on a newly seen task',async()=>{
  const {driver,follow,present,history,pressed}=fixture();
  const queue=[];
  for(let i=0;i<5;i++)queue.push([first,i,{grant:false}],[second,i,{grant:false}]);
  queue.push([first,5],[second,5],[first,6,{grant:false}],[second,6],[third,6]);
  let polls=0;
  const r=await follow(({signal})=>{
    assert.ok(signal instanceof AbortSignal);
    const item=queue[polls++];
    return item?present(...item):null;
  });
  assert.deepEqual([r.status,r.steps.length,polls],['done',15,16]);
  const expected=queue.map((_,i)=>[10,11,13].includes(i)?local:agent);
  assert.deepEqual(history,expected);
  assert.deepEqual(r.steps.map(s=>s.route),expected.map(c=>c===local?'local':'agent'));
  assert.deepEqual(pressed.slice(10,12),pairs[5].map(click));
  assert.deepEqual([driver.timing().decisions,driver.timing().localCompleted],[12,3]);
  anonymous(r,driver.counts(),driver.timing());
});

test('a learned action does not confer standing permission or cross an account, window or host boundary',async()=>{
  for(const change of ['scope','sessionKey','context']){
    const {host,select,warm}=fixture();
    await warm(first);
    await select(first,5,'local');
    await select(first,6,'agent',{}); // omitted grant
    if(change!=='scope')host[change]='private-other';
    await select(first,7,'agent',{allowLocal:true,scope:change==='scope'?'private-other':scope});
  }
});

test('a one-off spares trained goals and a recurring third task evicts only the least recently used one',async()=>{
  const {driver,warm,select}=fixture();
  await warm(first);
  await warm(second);
  assert.equal((await select(third,5)).direct,true);
  assert.equal(driver.routing().evictions,0);
  await select(first,5,'local');
  assert.equal((await select(third,6)).direct,undefined);
  assert.equal(driver.routing().evictions,1);
  await select(first,6,'local');
  assert.equal((await select(second,6,'agent')).direct,true);
});

test('an invalid or conflicting goal cannot be supplied via a notice or a previous turn',async()=>{
  for(const alter of [
    entry=>entry.notice,
    entry=>({notice:entry.notice}),
    entry=>({...entry,goal:'  '}),
    entry=>({...entry,notice:{...entry.notice,goal:first}})
  ]){
    const {driver,select,follow,present,history}=fixture();
    await select(first,0);
    let polls=0;
    const r=await follow(()=>++polls===1?alter(present(second,1)):null);
    assert.deepEqual([r.status,polls,history.at(-1)],['handoff',1,[]]);
    anonymous(r,driver.counts(),driver.timing());
  }
});

test('a repeated notification ID cannot gain a second click by naming a different goal',async()=>{
  const {follow,present,pressed}=fixture();
  let polls=0;
  const r=await follow(()=>{
    if(polls===2)return null;
    const entry=present(polls++?second:first,0);
    entry.notice.id='private-repeated';
    return entry;
  });
  assert.deepEqual([r.status,polls,pressed],['handoff',2,[click(pairs[0][0])]]);
  anonymous(r);
});

test('an identity change while waiting invalidates even a fresh notice for another goal',async()=>{
  const {host,follow,present,history}=fixture();
  let polls=0;
  const r=await follow(()=>{
    if(++polls===1)return present(first,0);
    host.sessionKey='private-new-window';
    return present(second,0);
  });
  assert.deepEqual([r.status,polls,history],['handoff',2,[agent,[]]]);
  anonymous(r);
});

test('a failed review stops the stream and a different goal cannot bypass an unresolved click',async()=>{
  for(const reject of ['review','local','outcome']){
    const {driver,follow,present,history,warm}=fixture();
    if(reject!=='review')await warm(first);
    let polls=0;
    const r=await follow(()=>++polls===1?present(first,5,{reject}):present(second,6));
    const expected=reject==='review'?agent:local;
    assert.deepEqual([r.status,polls,r.steps.at(-1).attempted],['inspect',1,true]);
    assert.deepEqual(history.at(-1),expected.slice(0,expected.indexOf(reject)+1));
    present(second,6);
    const blocked=await driver.run({scope,goal:second,allowLocal:true});
    assert.deepEqual([blocked.status,blocked.attempted,history.at(-1)],['handoff',false,[]]);
    anonymous(r,blocked,driver.counts(),driver.timing());
  }
});

test('a timed-out source retains the host lock and its late goal never executes',async()=>{
  const {driver,follow,present,history}=fixture();
  let release,waiting;
  const pending=new Promise(resolve=>{release=resolve;});
  const entry=present(first,0);
  let saved;
  try{
    const r=await follow(({signal})=>{waiting=signal;return pending;},{timeoutMs:100});
    assert.deepEqual([r.status,r.pendingHost,waiting.aborted,r.steps],['handoff',true,true,[]]);
    await assert.rejects(async()=>driver.run({scope,goal:second}),/already-running/);
    saved=driver.timing();
    anonymous(r,driver.counts(),saved);
  }finally{release(entry);}
  await yieldTurn();
  assert.deepEqual(history,[[]]);
  assert.deepEqual(driver.timing(),saved);
});

test('cancelling the first direct decision discards a late answer without clicking or teaching',async()=>{
  const {driver,present,history}=fixture();
  const ctl=new AbortController();
  let start,release,saved;
  const entered=new Promise(resolve=>{start=resolve;});
  const pending=new Promise(resolve=>{release=resolve;});
  present(first,0,{decide(signal){start(signal);return pending;}});
  const task=driver.run({scope,goal:first,allowLocal:true,signal:ctl.signal});
  try{
    const signal=await Promise.race([entered,task.then(()=>assert.fail('no decision'))]);
    ctl.abort();
    const r=await task;
    assert.deepEqual([r.status,r.attempted,r.pendingHost,signal.aborted],['handoff',false,true,true]);
    saved=driver.timing();
    assert.deepEqual([saved.decisions,saved.attempts,saved.selected],[1,0,0]);
    anonymous(r,driver.counts(),saved);
  }finally{release(click(pairs[0][0]));}
  await yieldTurn();
  assert.deepEqual(history,[['capture','decide']]);
  assert.deepEqual(driver.timing(),saved);
});

test('the same event cannot gain another click by switching goals across calls',async()=>{
  const {driver,host,present,select,pressed,history}=fixture();
  await select(first,0);
  await select(second,0);
  const capture=host.capture;
  present(first,1);
  host.capture=()=>({...capture(),version:1});
  const result=await driver.run({goal:first,scope,allowLocal:true});
  assert.deepEqual([result.status,result.reason,pressed.length],['handoff','stale-version',2]);
  assert.deepEqual(history.at(-1),['capture']);
});

test('a fixed-goal connection refuses a different per-turn goal before observing anything',()=>{
  const {connectVision}=require('../index.cjs');
  const {host}=fixture();
  const d=connectVision({host,goal:first,vision:{decide:assert.fail,verify:assert.fail}});
  assert.throws(()=>d.run({scope,goal:second}),/invalid-driver-goal/);
  assert.throws(()=>d.follow({scope,goal:second,next:assert.fail,maxSteps:1,timeoutMs:200}),/invalid-driver-goal/);
  assert.deepEqual(d.counts(),{decisions:0,reviews:0,localChecks:0});
});
