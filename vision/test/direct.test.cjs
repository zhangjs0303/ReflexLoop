'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {join}=require('node:path');
const {setImmediate:turn}=require('node:timers/promises');
const {createAgentLoop,createRecordedLoop}=require('../agent-loop.cjs');
const {attachPixelAgent,openPixelDriver}=require('../agent-driver.cjs');
const {connectVision,openStoredVision}=require('../example-harness.cjs');
const {image}=require('./raster.cjs');

const scope='private-preview';
const [before,after]=[false,true].map(on=>image(60,32,(x,y)=>
  on&&x>=10&&x<17&&y>=10&&y<17?[42,42,42]:[240,240,240]));
const action={op:'click',x:13,y:12};
const receipt={action,after,verified:true};
const request=(version,perform)=>({scope,version,before,perform});

function surface(){
  return {context:scope,sessionKey:'user',reversibleSurface:true,
    version:1,frame:before,clicks:0,
    capture(){return {png:this.frame,version:this.version};},
    act(current,point){
      assert.deepEqual(current,this.capture());
      assert.deepEqual(point,action);
      this.frame=after;this.version++;this.clicks++;
      return this.capture();
    }};
}

test('direct is explicit, incompatible with learning/storage, and cannot spend a local grant',async()=>{
  const options={host:surface(),perform:assert.fail,verifyLocal:assert.fail};
  for(const direct of [null,0,1,'false',{},[]]){
    assert.throws(()=>createAgentLoop({direct}));
    assert.throws(()=>attachPixelAgent({...options,direct}));
  }
  for(const conflict of [{bindings:true},{adaptive:true},{reorder:true},{auto:true},
    {visualMatch:true},{visualProfiles:2},{sceneLimit:3},{factorLimit:4},{auditEvery:4},
    {shadowMatches:4},{memory:{}}]){
    assert.throws(()=>createAgentLoop({direct:true,...conflict}));
    assert.throws(()=>attachPixelAgent({...options,direct:true,...conflict}));
  }
  assert.throws(()=>createRecordedLoop({direct:true},{scope,floor:0,record:assert.fail}));
  assert.throws(()=>openPixelDriver({...options,direct:true,memory:{}}));
  assert.deepEqual(createAgentLoop({direct:false}).stats(),createAgentLoop().stats());
  const direct=attachPixelAgent({...options,direct:true});
  assert.throws(()=>direct.run({scope,allowLocal:true}),/invalid-driver-options/);
  const loop=createAgentLoop({direct:true});
  const r=await loop.run({...request(1,assert.fail),tryLocal:assert.fail});
  assert.deepEqual([r.direct,r.status,r.reason,r.route,r.localCalls,r.agentCalls],
    [true,'handoff','invalid-request','none',0,0]);
});

test('no learner is constructed, including repeated resets and scope changes',()=>{
  // Poison the factories in an isolated process before the loop is imported.
  const code=`
    const assert=require('node:assert/strict');
    for(const [path,name] of [['pixel-factors','createFactorMemory'],['agent-scenes','createSceneMemory'],
      ['agent-auto','createAutoMemory'],['agent-order','createOrderMemory'],
      ['visual-match','createVisualMatch'],['agent-adaptive','createAdaptiveMemory']])
      require('./'+path+'.cjs')[name]=()=>{throw Error('learner reached')};
    const {createAgentLoop}=require('./agent-loop.cjs');
    assert.throws(()=>createAgentLoop(),/learner reached/);
    const loop=createAgentLoop({direct:true});
    for(const scope of ['a','b']){
      loop.forget();loop.discardViews();
      loop.run({scope,version:1,before:Buffer.from('bad'),perform:assert.fail})
        .then(r=>assert.equal(r.reason,'invalid-image'));
    }
  `;
  execFileSync(process.execPath,['--unhandled-rejections=strict','-e',code],
    {cwd:join(__dirname,'..'),env:{},timeout:10000,stdio:'pipe'});
});

test('repeated identical screens always require an independent callback with no hint',async()=>{
  let calls=0;
  const loop=createAgentLoop({direct:true});
  const perform=(...args)=>{assert.deepEqual(args,[]);calls++;return receipt;};
  for(let n=1;n<=12;n++){
    const r=await loop.run(request(n,perform));
    assert.deepEqual([r.status,r.reason,r.route,r.agentCalls,r.agentCompleted,r.localCalls,
      r.localCompleted,r.audits,r.eligible,r.agreed,r.shadowAccepted,r.repeatAccepted],
      ['selected','direct','agent',n,n,0,0,0,false,null,false,false]);
    assert.equal(r.direct,true);
    for(const key of ['profiles','examples','mechanism','candidates','habit','before','after','action'])
      assert.equal(Object.hasOwn(r,key),false);
  }
  assert.equal((await loop.run(request(12,assert.fail))).reason,'stale-version');
  assert.equal(calls,12);
});

test('direct still validates pre/post images, changed pixels, decisions and independent receipts',async()=>{
  const invalid=await createAgentLoop({direct:true}).run({...request(1,assert.fail),before:Buffer.from('bad')});
  assert.deepEqual([invalid.route,invalid.status,invalid.reason],['none','handoff','invalid-image']);
  for(const [response,status] of [
    [{...receipt,after:before},'inspect'],[{...receipt,after:Buffer.from('bad')},'inspect'],
    [{...receipt,after:image(61,32,()=>[240,240,240])},'inspect'],
    [{...receipt,verified:false},'inspect'],[{...receipt,action:{...action,x:60}},'inspect'],
    [{action:{op:'stop'}},'stopped']]){
    const loop=createAgentLoop({direct:true});
    const r=await loop.run(request(1,()=>response));
    assert.deepEqual([r.status,r.locked,r.agentCompleted,r.route],[status,true,0,'agent']);
    const later=await loop.run(request(2,assert.fail));
    assert.deepEqual([later.direct,later.route,later.reason],[true,'none','needs-reset']);
  }
});

test('the direct host hook gets only a PNG and single-use input, and checks the approved effect',async()=>{
  for(const approved of [true,false]){
    const host=surface();
    let tool;
    const driver=attachPixelAgent({host,direct:true,verifyLocal:assert.fail,
      async perform({png,click,signal}){
        assert.deepEqual(png,before);
        assert.equal(signal.aborted,false);
        tool=click;
        assert.deepEqual(await click(action),after);
        return approved;
      }});
    const r=await driver.run({scope});
    assert.deepEqual([r.direct,r.route,r.status,r.attempted,host.clicks],
      [true,'agent',approved?'selected':'inspect',true,1]);
    assert.throws(()=>tool(action),/expired-click/);
    const later=await driver.run({scope});
    assert.deepEqual([later.direct,later.route,later.status,host.clicks],[true,'none','handoff',1]);
  }
});

test('direct vision decides and reviews every turn, with the independent outcome check still required',async()=>{
  const host=surface(),goal='Choose a reversible preview',calls=[];
  const options={host,direct:true,goal,verifyLocal:assert.fail,vision:{
    decide(input){assert.deepEqual(input,{goal,png:before,width:60,height:32});calls.push('choose');return action;},
    verify(input){assert.deepEqual(input,{goal,after});calls.push('review');return true;}
  },checkOutcome(input){
    assert.deepEqual(input.before,before);assert.deepEqual(input.after,after);
    assert.deepEqual(input.action,action);calls.push('check');
    return host.clicks<3;
  }};
  await assert.rejects(openStoredVision({...options,memory:{}}),/invalid-direct-mode/);
  const driver=connectVision(options);
  assert.throws(()=>driver.run({scope,allowLocal:true}),/invalid-driver-options/);
  for(let i=1;i<=3;i++){
    host.frame=before;host.version++;
    const r=await driver.run({scope});
    assert.deepEqual([r.direct,r.route,r.status],[true,'agent',i<3?'selected':'inspect']);
    assert.deepEqual(calls.splice(0),['choose','review','check']);
    assert.deepEqual(driver.counts(),{decisions:i,reviews:i,localChecks:0});
  }
  assert.equal((await driver.run({scope})).reason,'needs-reset');
  assert.equal(host.clicks,3);
});

test('cancelling direct input holds the shared gate against an adaptive driver until settlement',async()=>{
  const host=surface(),act=host.act.bind(host);
  let started,release;
  const entered=new Promise(resolve=>{started=resolve;});
  const pending=new Promise(resolve=>{release=resolve;});
  host.act=async(...args)=>{const result=act(...args);started();await pending;return result;};
  const perform=async({click})=>{await click(action);return true;};
  const direct=attachPixelAgent({host,direct:true,perform});
  const other=attachPixelAgent({host,adaptive:true,perform:assert.fail});
  const ctl=new AbortController();
  const first=direct.run({scope,signal:ctl.signal});
  await entered;ctl.abort();
  const r=await first;
  assert.deepEqual([r.direct,r.pendingHost,r.attempted,r.status,r.reason],[true,true,true,'inspect','aborted']);
  await assert.rejects(other.run({scope}),/already-running/);
  assert.throws(()=>direct.forget(),/already-running/);
  release();await turn();
  assert.equal((await direct.run({scope})).reason,'needs-reset');
  assert.equal(host.clicks,1);
});
