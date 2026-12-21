'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {performance}=require('node:perf_hooks');
const {createPixelPage,createVisionRouter}=require('../index.cjs');
const {image}=require('./raster.cjs');

const command={op:'click',x:13,y:12};
const before=image(60,32,()=>[240,240,240]);
const after=image(60,32,(x,y)=>x>=10&&x<17&&y>=10&&y<17?[42,42,42]:[240,240,240]);
function fixture(t){
  const events=[],frame={};
  let grants=0;
  const page=Object.assign(new EventEmitter(),{
    owner:'account-1',token:'render-1',png:before,isClosed:()=>false,mainFrame:()=>frame,
    viewportSize:()=>({width:60,height:32}),
    async screenshot(){events.push('image');return page.png;},
    mouse:{async click(x,y){
      events.push([x,y]);
      page.png=after;
      page.onClick?.();
    }}
  });
  const host=createPixelPage({page,context:'dispatch-preview',reversibleSurface:true,
    authority:()=>page.owner,
    async authorize(options){
      assert.deepEqual(Object.keys(options).sort(),['page','signal']);
      events.push('grant');
      grants++;
      await page.onGrant?.(grants);
      return page.token;
    }});
  t.after(()=>host.close());
  return {host,page,events,clicks:()=>events.filter(Array.isArray)};
}
const observe=['grant','image','grant'];

function routerFixture(t){
  let now=100;
  const original=Object.getOwnPropertyDescriptor(performance,'now');
  Object.defineProperty(performance,'now',{configurable:true,value:()=>now});
  t.after(()=>{if(original)Object.defineProperty(performance,'now',original);else delete performance.now;});
  const state=fixture(t),{host,events}=state;
  const router=createVisionRouter({host,review:'agent',measure:true,vision:{
    decide(){events.push('decide');return command;},
    verify({after:png}){events.push('verify');return png.equals(after);}
  }});
  const run=()=>router.run({scope:'dispatch-test',goal:'Select the item',dispatchWithinMs:1000,timeoutMs:5000});
  return {...state,run,advance:ms=>{now+=ms;}};
}

test('the router hands off without input if the final browser authorization crosses its deadline',async t=>{
  const {page,run,advance,events,clicks}=routerFixture(t);
  page.onGrant=n=>{if(n===4)advance(1001);};
  const turn=await run();
  assert.deepEqual([turn.status,turn.reason],['handoff','dispatch-expired']);
  assert.deepEqual(turn.dispatch,{limitMs:1000,committedMs:null,expired:true});
  assert.deepEqual(events,[...observe,'decide',...observe]);
  assert.deepEqual(clicks(),[]);
});

test('the router verifies a timely click even when the browser returns after the input window',async t=>{
  const {page,run,advance,events}=routerFixture(t);
  page.onGrant=n=>{if(n===4)advance(999);};
  page.onClick=()=>advance(2);
  const turn=await run();
  assert.deepEqual([turn.status,turn.route],['selected','agent']);
  assert.deepEqual(turn.dispatch,{limitMs:1000,committedMs:999,expired:false});
  assert.deepEqual(events,[...observe,'decide',...observe,[13,12],...observe,'verify',...observe]);
});

test('the browser advertises guarded input without changing legacy capture or act',async t=>{
  const {host,events}=fixture(t);
  assert.equal(host.guardedInput,true);
  assert.ok(Object.isFrozen(host));
  assert.equal(Object.keys(host).includes('guardedInput'),false);
  const shot=await host.capture();
  assert.deepEqual((await host.act(shot,command)).png,after);
  assert.deepEqual(events,[...observe,...observe,[13,12],...observe]);
});

test('only act accepts a dispatch gate and a malformed gate cannot leave a usable snapshot',async t=>{
  const {host,clicks,events}=fixture(t);
  await assert.rejects(host.capture({commit:assert.fail}),{code:'invalid-pixel-commit'});
  assert.deepEqual(events,[]);
  for(const commit of [false,true,1,'yes',null,{}]){
    const shot=await host.capture();
    await assert.rejects(host.act(shot,command,{commit}),{code:'invalid-pixel-commit'});
    await assert.rejects(host.act(shot,command),{code:'invalid-pixel-snapshot'});
  }
  assert.deepEqual(clicks(),[]);
});

test('commit follows both fresh grants, dispatches before the next microtask and never gates readback',async t=>{
  const {host,page,events}=fixture(t);
  let open=true;
  page.onClick=()=>{open=false;};
  const result=await host.act(await host.capture(),command,{commit(...args){
    assert.deepEqual(args,[]);
    assert.equal(open,true);
    events.push('commit');
    queueMicrotask(()=>events.push('later'));
    return true;
  }});
  assert.equal(open,false);
  assert.deepEqual(events,[...observe,...observe,'commit',[13,12],'later',...observe]);
  assert.deepEqual(result.png,after);
  assert.deepEqual(await host.capture(),result);
});

test('a slow final authorization can expire the dispatch even after a matching screenshot',async t=>{
  const {host,page,events,clicks}=fixture(t);
  const shot=await host.capture();
  let release,arrived,now=0;
  const wait=new Promise(resolve=>{release=resolve;});
  const ready=new Promise(resolve=>{arrived=resolve;});
  page.onGrant=n=>{if(n===4){arrived();return wait;}};
  const expired=Object.assign(Error('dispatch-expired'),{code:'dispatch-expired'});
  const pending=host.act(shot,command,{commit(){
    events.push('commit');
    if(now>=5)throw expired;
    return true;
  }});
  await ready;
  assert.deepEqual(events,[...observe,...observe]);
  await assert.rejects(host.capture(),{code:'pixel-page-busy'});
  now=5;
  release();
  await assert.rejects(pending,err=>err===expired);
  assert.deepEqual(events,[...observe,...observe,'commit']);
  await assert.rejects(host.act(shot,command),{code:'invalid-pixel-snapshot'});
  assert.deepEqual(clicks(),[]);
});

test('no truthy substitutes, promises or rejected async approvals can send input',async t=>{
  const {host,clicks}=fixture(t);
  for(const commit of [()=>false,()=>1,()=>undefined,()=>({ok:true}),
    ()=>({then:assert.fail}),async()=>true,async()=>{throw Error('rejected');}]){
    const shot=await host.capture();
    await assert.rejects(host.act(shot,command,{commit}),{code:'pixel-commit-denied'});
    await assert.rejects(host.act(shot,command),{code:'invalid-pixel-snapshot'});
  }
  assert.deepEqual(clicks(),[]);
});

test('a stale frame, authority, grant, altered click or aborted signal never reaches commit',async t=>{
  for(const change of [
    (p)=>{p.png=after;},p=>{p.token='render-2';},p=>{p.owner='account-2';},
    p=>p.emit('framenavigated'),(_,a)=>{a.x++;},(_,a,c)=>c.abort()
  ]){
    const {host,page,clicks}=fixture(t),shot=await host.capture();
    const action={...command},ctl=new AbortController();
    page.onGrant=n=>{if(n===3)change(page,action,ctl);};
    let called=false;
    await assert.rejects(host.act(shot,action,{signal:ctl.signal,commit(){called=true;return true;}}));
    assert.equal(called,false);
    assert.deepEqual(clicks(),[]);
  }
});

test('a synchronous abort or navigation from inside the gate cannot be spent',async t=>{
  for(const event of ['abort','close','framenavigated']){
    const {host,page,clicks}=fixture(t),shot=await host.capture(),ctl=new AbortController();
    await assert.rejects(host.act(shot,command,{signal:ctl.signal,commit(){
      if(event==='abort')ctl.abort();else page.emit(event);
      return true;
    }}));
    assert.deepEqual(clicks(),[]);
  }
});

test('a failure after dispatch is unconfirmed and cannot be retried with the same input',async t=>{
  const {host,page,clicks}=fixture(t),shot=await host.capture();
  page.onClick=()=>{throw Error('uncertain effect');};
  let commits=0;
  const options={commit(){commits++;return true;}};
  await assert.rejects(host.act(shot,command,options),{code:'pixel-input-unconfirmed'});
  await assert.rejects(host.act(shot,command,options),{code:'invalid-pixel-snapshot'});
  assert.equal(commits,1);
  assert.deepEqual(clicks(),[[13,12]]);
});
