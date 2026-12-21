'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {join}=require('node:path');
const {setImmediate:nextTurn}=require('node:timers/promises');
const {createVisionRouter,connectVision,openStoredVision}=require('../index.cjs');
const {draw,click,pairs}=require('./visual-match.test.cjs');

// Answers belong to the synthetic surface and the scripted teacher only.
// The reviewer gets the same two arguments regardless of who chose the row.
const scope='private-session',top='private-upper',bottom='private-lower';
function fixture(options={}){
  let version=0,frame,view,events;
  const history=[],clicks=[],reviews=[];
  function present(goal,i,allowLocal=false,hooks={}){
    const row=pairs[i][goal===top?0:1];
    view={goal,before:draw(i),after:draw(i,row),action:click(row),...hooks};
    frame={version:++version,png:view.before};
    history.push(events=[]);
    return {goal,notice:{id:'private-record-'+version,version,allowLocal}};
  }
  const host={context:'private-preview',reversibleSurface:true,
    capture(){events.push(frame.png===view.before?'capture':'receipt');return frame;},
    act(pin,action){
      events.push('click');
      assert.equal(pin,frame);
      assert.deepEqual(action,view.action);
      clicks.push(action);
      return frame={version:++version,png:view.after};
    }};
  const vision={
    decide(req,{signal}){
      events.push('decide');
      assert.ok(signal instanceof AbortSignal);
      assert.deepEqual(req,{goal:view.goal,png:view.before,width:224,height:384});
      return view.stop?{op:'stop'}:{...view.action};
    },
    async verify(...args){
      events.push('review');
      const [req,opts]=args;
      assert.equal(args.length,2);
      assert.deepEqual(Reflect.ownKeys(req).sort(),['after','goal']);
      assert.deepEqual(Reflect.ownKeys(opts),['signal']);
      assert.ok(opts.signal instanceof AbortSignal);
      assert.deepEqual(req,{goal:view.goal,after:view.after});
      reviews.push(req.goal);
      return view.review?view.review(opts.signal):true;
    }};
  function checkOutcome({signal,...data}){
    events.push('outcome');
    const {goal,before,after,action}=view;
    assert.ok(signal instanceof AbortSignal);
    assert.deepEqual(data,{goal,before,after,action});
    return view.accept!==false;
  }
  const config={host,vision,review:'agent',measure:true,...options};
  if(options.checkOutcome===true)config.checkOutcome=checkOutcome;
  const driver=createVisionRouter(config);
  const run=(goal=top,extra={})=>driver.run({scope,goal,...extra});
  async function warm(){
    for(let i=0;i<5;i++){
      present(top,i);
      const result=await run();
      assert.deepEqual([result.status,result.route],['selected','agent']);
    }
  }
  const follow=next=>driver.follow({scope,next,maxSteps:24,timeoutMs:10000});
  return {driver,config,present,run,warm,follow,clicks,history,reviews};
}

test('two goals on identical pixels can skip two decisions but never the two independent reviews',async()=>{
  const {present,driver,follow,clicks,history,reviews}=fixture();
  const queue=[];
  for(let i=0;i<6;i++)for(const goal of [top,bottom])queue.push([goal,i,i===5]);
  let n=0;
  const stream=await follow(()=>n<queue.length?present(...queue[n++]):null);
  assert.deepEqual([stream.status,stream.selected,stream.localCompleted],['done',12,2]);
  assert.deepEqual(clicks.slice(-2),pairs[5].map(click));
  assert.deepEqual(reviews,queue.map(([goal])=>goal));
  let reviewedMs=0;
  for(const [i,step] of stream.steps.entries()){
    const t=step.timing,local=i>=10;
    assert.deepEqual(history[i],['capture',...(local?[]:['decide']),'click','review','receipt']);
    assert.equal(t.route,local?'local':'agent');
    assert.deepEqual([t.decisions,t.reviews,t.localChecks,t.outcomeChecks],[local?0:1,1,0,0]);
    assert.equal(t.localCheckMs,0);
    assert.ok(t.reviewMs>0&&t.reviewMs<=t.elapsedMs);
    if(local)assert.equal(t.decisionMs,0);
    reviewedMs+=t.reviewMs;
  }
  const totals=driver.timing();
  assert.equal(totals.reviewMs,reviewedMs);
  assert.deepEqual([totals.decisions,totals.reviews,totals.localChecks,totals.localCompleted],[10,12,0,2]);
  assert.deepEqual(driver.counts(),{decisions:10,reviews:12,localChecks:0});
  assert.doesNotMatch(JSON.stringify([stream,totals,driver.routing()]),/private-|iVBOR/);
});

test('local permission expires after one click and meter-free runs still review both paths',async()=>{
  const {present,run,warm,driver,history}=fixture({measure:false});
  await warm();
  present(top,5);
  assert.equal((await run(top,{allowLocal:true})).route,'local');
  present(top,6);
  assert.equal((await run()).route,'agent');
  assert.deepEqual(history.slice(-2),[
    ['capture','click','review','receipt'],['capture','decide','click','review','receipt']]);
  assert.deepEqual(driver.counts(),{decisions:6,reviews:7,localChecks:0});
  assert.equal(driver.timing,undefined);
});

test('only avoidable decision time counts toward minAgentMs when the reviewer is mandatory',async()=>{
  // Stub the callback clock only. Host deadlines keep their original clock.
  const original=Object.getOwnPropertyDescriptor(globalThis,'performance');
  let now=0,decisionMs=9;
  Object.defineProperty(globalThis,'performance',{configurable:true,value:{now:()=>now}});
  try{
    const {driver,config,present,run}=fixture({minAgentMs:10,measure:false});
    const {decide,verify}=config.vision;
    config.vision.decide=(...args)=>{now+=decisionMs;return decide(...args);};
    config.vision.verify=(...args)=>{now+=1000;return verify(...args);};
    present(top,0);
    assert.equal((await run()).status,'selected');
    assert.deepEqual([driver.routing().bypassed,driver.routing().waitingGoals],[1,0]);
    decisionMs=10;
    present(top,1);
    assert.equal((await run()).status,'selected');
    assert.deepEqual([driver.routing().bypassed,driver.routing().waitingGoals],[1,1]);
    assert.equal(now,2019);
  }finally{Object.defineProperty(globalThis,'performance',original);}
});

test('host acceptance is an additional check on either path and cannot overrule the reviewer',async()=>{
  for(const local of [false,true])for(const reject of ['agent','host',null]){
    const {present,run,warm,history,driver,clicks}=fixture({checkOutcome:true});
    if(local)await warm();
    present(top,5,true,{review:()=>reject!=='agent',accept:reject!=='host'});
    const result=await run(top,{allowLocal:true});
    assert.deepEqual([result.status,result.route],[reject?'inspect':'selected',local?'local':'agent']);
    const expected=['capture',...(local?[]:['decide']),'click','review'];
    if(reject!=='agent')expected.push('outcome');
    if(!reject)expected.push('receipt');
    assert.deepEqual(history.at(-1),expected);
    assert.equal(result.timing.outcomeChecks,reject==='agent'?0:1);
    assert.equal(result.timing.reviews,1);
    assert.equal(driver.timing().localCompleted,Number(local&&!reject));
    if(reject){
      present(bottom,6);
      const blocked=await run(bottom);
      assert.deepEqual([blocked.reason,blocked.attempted,history.at(-1)],['needs-reset',false,[]]);
    }
    assert.equal(clicks.length,local?6:1);
  }
});

test('an exception or non-boolean agreement after a local click stops the queue without retry',async()=>{
  for(const review of [()=>{throw Error('private-review');},()=>({ok:true})]){
    const {present,warm,follow,driver,history,reviews,clicks}=fixture();
    await warm();
    let reads=0;
    const r=await follow(()=>++reads===1?present(top,5,true,{review}):null);
    assert.deepEqual([r.status,r.selected,r.attempts,reads,clicks.length,reviews.length],['inspect',0,1,1,6,6]);
    assert.deepEqual(history.at(-1),['capture','click','review']);
    assert.deepEqual(driver.counts(),{decisions:5,reviews:6,localChecks:0});
    assert.doesNotMatch(JSON.stringify(r),/private-/);
    assert.equal((await follow(assert.fail)).reason,'needs-reset');
  }
});

test('an interrupted local review keeps the input lock and a late pass cannot change the outcome',async()=>{
  for(const timeout of [false,true]){
    const {driver,present,run,warm,history,reviews,clicks}=fixture();
    await warm();
    const controller=new AbortController();
    let enter,release,snapshot;
    const started=new Promise(resolve=>{enter=resolve;});
    const waiting=new Promise(resolve=>{release=resolve;});
    present(top,5,true,{review:signal=>{enter(signal);return waiting;}});
    const task=run(top,{allowLocal:true,signal:controller.signal,timeoutMs:timeout?200:5000});
    try{
      const signal=await Promise.race([started,task.then(()=>assert.fail('review never started'))]);
      if(!timeout)controller.abort();
      const result=await task;
      assert.deepEqual([result.status,result.reason,result.route,result.pendingHost,signal.aborted],
        ['inspect',timeout?'timeout':'aborted','local',true,true]);
      assert.deepEqual([result.timing.reviews,result.timing.localChecks],[1,0]);
      await assert.rejects(async()=>run(bottom),/already-running/);
      snapshot=driver.timing();
      assert.deepEqual([snapshot.reviews,snapshot.localCompleted,snapshot.unsettled],[6,0,1]);
    }finally{release(true);}
    await nextTurn();
    assert.deepEqual(history.at(-1),['capture','click','review']);
    assert.deepEqual(driver.timing(),snapshot);
    present(bottom,6);
    assert.equal((await run(bottom)).reason,'needs-reset');
    assert.deepEqual([reviews.length,clicks.length],[6,6]);
  }
});

test('a stop before input requires neither a review nor a business check',async()=>{
  const {driver,run,present,clicks}=fixture({checkOutcome:true});
  present(top,0,false,{stop:true});
  const r=await run();
  assert.deepEqual([r.status,r.attempted,r.timing.outcomeChecks,clicks.length],['stopped',false,0,0]);
  assert.deepEqual(driver.counts(),{decisions:1,reviews:0,localChecks:0});
});

test('direct control keeps changing goals but no examples, predictions or grants',async()=>{
  const {driver,run,follow,present,history}=fixture({direct:true,checkOutcome:true});
  const empty={capacity:0,activeGoals:0,waitingGoals:0,retainedSeedBytes:0,promotions:0,evictions:0,bypassed:0};
  assert.deepEqual(driver.routing(),empty);
  assert.throws(()=>run(top,{allowLocal:true}),/invalid-driver-options/);
  const invalid=await follow(()=>present(top,0,true));
  assert.deepEqual([invalid.status,invalid.reason,history.at(-1)],['handoff','invalid-ready',[]]);
  let i=0;
  const stream=await follow(()=>i<12?present(i%2?bottom:top,Math.floor(i++/2)):null);
  assert.deepEqual([stream.status,stream.selected,stream.localCompleted],['done',12,0]);
  for(const step of stream.steps){
    assert.deepEqual([step.route,step.direct,step.timing.outcomeChecks],['agent',true,1]);
  }
  assert.deepEqual(driver.routing(),empty);
  assert.deepEqual(driver.counts(),{decisions:12,reviews:12,localChecks:0});
});

test('direct control never constructs a learner on first use, repetition or reset',()=>{
  // Isolate factory guards from all other tests, including the host SDK.
  const code=`
    const assert=require('node:assert/strict');
    const loop=require('./agent-loop.cjs'),create=loop.createAgentLoop;
    loop.createAgentLoop=opts=>{assert.equal(opts?.direct,true);return create(opts);};
    const {draw,click,pairs}=require('./test/visual-match.test.cjs');
    const {createVisionRouter}=require('./index.cjs');
    let i,frame;
    const host={context:'fixture',reversibleSurface:true,capture(){return frame;},
      act(){return frame={version:2*i+2,png:draw(i,pairs[i][0])};}};
    const vision={decide:()=>click(pairs[i][0]),verify:()=>true};
    const driver=createVisionRouter({host,vision,review:'agent',direct:true});
    (async()=>{
      for(i=0;i<6;i++){
        if(i===3)driver.forget();
        frame={version:2*i+1,png:draw(i)};
        assert.equal((await driver.run({scope:'fixture',goal:'select'})).status,'selected');
      }
    })();
  `;
  execFileSync(process.execPath,['--unhandled-rejections=strict','-e',code],
    {cwd:join(__dirname,'..'),env:{},timeout:10000,stdio:'pipe'});
});

test('agent review must be explicit and unambiguous before any capture',async()=>{
  const {config,history}=fixture();
  const {review,...legacy}=config;
  for(const conflict of [
    {review:'automatic'},{review:false},{review:null},{verifyLocal:()=>true},{verifyLocal:undefined},{checkOutcome:'yes'},
    {direct:'true'},{direct:true,capacity:2},{direct:true,minAgentMs:0},
    {direct:true,shadowMatches:2},{direct:true,auditEvery:8}
  ])assert.throws(()=>createVisionRouter({...config,...conflict}));
  assert.throws(()=>createVisionRouter(legacy));
  assert.throws(()=>createVisionRouter({...legacy,direct:true,verifyLocal:()=>true,checkOutcome:()=>true}));
  assert.throws(()=>createVisionRouter({...config,vision:{decide:assert.fail}}));
  let reads=0;
  assert.throws(()=>createVisionRouter({...legacy,get review(){reads++;return 'agent';}}));
  assert.throws(()=>createVisionRouter(Object.assign(Object.create({review:'agent'}),legacy)));
  assert.equal(reads,0);
  assert.throws(()=>connectVision({...config,goal:top}),/review-requires-router/);
  await assert.rejects(openStoredVision({...config,goal:top}),/review-requires-router/);
  assert.deepEqual(history,[]);
});
