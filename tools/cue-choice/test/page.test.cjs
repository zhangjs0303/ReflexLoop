'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {encodePlane}=require('../sdk.cjs');
const {createCuePageRouter}=require('../page.cjs');
const solid=n=>encodePlane({width:32,height:24,pixels:Buffer.alloc(32*24*3,n)}).png;
const cue=solid(233),list=solid(183),effect=solid(138);
const request={scope:'offline',goal:'Select the previous visual item.',timeoutMs:5000};
function fixture(extra={}){
  const state={n:1,authority:'a',current:cue,clicks:[],decisions:0,checks:0,permits:0};
  const page=new EventEmitter(),frame={};
  page.mainFrame=()=>frame;
  page.isClosed=()=>false;
  page.viewportSize=()=>({width:32,height:24});
  page.screenshot=async()=>Buffer.from(state.current);
  page.mouse={async click(x,y){
    state.clicks.push([x,y]);state.n++;state.current=effect;
    await extra.clicked?.(state);
  }};
  const config={
    page,context:'isolated',reversibleSurface:true,
    epoch:async()=>state.n,
    authority:()=>state.authority,
    async awaitChoice(){state.n++;state.current=list;await extra.next?.(state);},
    async permit({action}){
      state.permits++;assert.ok(Object.isFrozen(action));
      return extra.permit?extra.permit(state):true;
    },
    async decide(){
      state.decisions++;await extra.decide?.(state);
      return {op:'click',x:9,y:12};
    },
    async checkOutcome({after}){
      state.checks++;await extra.check?.(state);
      return after.equals(effect);
    }
  };
  return {page,state,config,open:()=>createCuePageRouter(config)};
}
test('single ownership, explicit consent, one actual current action and readback',async()=>{
  const {config,open,state}=fixture();
  for(const k of ['permit','authority','epoch','awaitChoice','decide','checkOutcome','reversibleSurface']){
    assert.throws(()=>createCuePageRouter({...config,[k]:undefined}));
  }
  const worker=open();
  assert.throws(open);
  const result=await worker.run(request);
  assert.equal(result.status,'selected',JSON.stringify(result));
  assert.equal(result.dispatched,true);
  assert.deepEqual(state.clicks,[[9,12]]);
  assert.deepEqual([state.decisions,state.checks,state.permits],[1,1,1]);
  worker.close();await assert.rejects(worker.run(request));open().close();
});
test('denied point, stale epoch, new pixels or authority loss during permit are final',async()=>{
  for(const permit of [()=>false,()=>1,s=>{s.n++;return true;},s=>{s.current=cue;return true;},
    s=>{s.authority='b';return true;}]){
    const {open,state}=fixture({permit}),r=open();
    const result=await r.run(request);
    assert.notEqual(result.status,'selected');assert.equal(result.dispatched,false);
    assert.deepEqual([state.permits,state.checks,state.clicks],[1,0,[]]);
    assert.equal((await r.run(request)).reason,'needs-reset');
    r.close();
  }
});
test('veto dead sessions and unobserved intermediate states without consulting teacher',async()=>{
  for(const next of [s=>{s.n++;},s=>{s.n--;},s=>{s.authority='new';},s=>{s.n=2.2;}]){
    const {open,state}=fixture({next}),r=open();
    const result=await r.run(request);
    assert.notEqual(result.status,'selected');
    assert.deepEqual([state.decisions,state.permits,state.clicks],[0,0,[]]);
    r.close();
  }
});
test('in-flight cancellation holds the session until the callback has actually settled',async()=>{
  const abort=new AbortController();
  let wake;
  const {open,state}=fixture({permit:()=>new Promise(resolve=>{wake=resolve;abort.abort();})});
  const r=open();
  const result=await r.run({...request,signal:abort.signal});
  assert.equal(result.pendingHost,true);assert.equal(result.dispatched,false);
  assert.throws(()=>r.close());assert.throws(()=>r.forget());
  await assert.rejects(r.run(request));assert.throws(open);
  wake(true);await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(state.clicks,[]);
  assert.equal((await r.run(request)).reason,'needs-reset');
  r.close();
});
test('no retries after the accepted effect becomes stale or the target loses focus',async()=>{
  for(const change of [s=>{s.n++;},s=>{s.authority='new';},s=>{s.current=cue;}]){
    const {open,state}=fixture({check:change}),r=open();
    const result=await r.run(request);
    assert.equal(result.status,'inspect');assert.equal(result.dispatched,true);
    assert.deepEqual(state.clicks,[[9,12]]);
    assert.equal((await r.run(request)).reason,'needs-reset');
    r.close();
  }
});
test('an expired dispatch budget cannot be reclaimed with a late decision',async()=>{
  const {open,state}=fixture({decide:()=>new Promise(resolve=>setTimeout(resolve,120))});
  const r=open();
  const answer=await r.run({...request,dispatchWithinMs:40});
  assert.equal(answer.dispatch.expired,true);
  assert.equal(answer.dispatched,false);
  await new Promise(resolve=>setTimeout(resolve,140));
  assert.equal(state.permits,0);
  assert.deepEqual(state.clicks,[]);r.close();
});
