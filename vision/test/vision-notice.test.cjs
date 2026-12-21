'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {createPixelPage,connectVision}=require('../index.cjs');
const {image}=require('./raster.cjs');

const scope='offline-preview';
const before=image(60,32,()=>[240,240,240]);
const after=image(60,32,(x,y)=>x>=10&&x<17&&y>=10&&y<17?[42,42,42]:[240,240,240]);
const action={op:'click',x:13,y:12};

function fixture(t){
  const calls=[],frame={};
  const page=Object.assign(new EventEmitter(),{
    token:'private-epoch-one',pixels:before,isClosed:()=>false,mainFrame:()=>frame,
    viewportSize:()=>({width:60,height:32}),
    async screenshot(){calls.push('image');return page.pixels;},
    mouse:{async click(x,y){calls.push([x,y]);page.pixels=after;}}
  });
  const host=createPixelPage({page,context:scope,reversibleSurface:true,authorize:()=>page.token});
  t.after(()=>host.close());
  const driver=connectVision({host,direct:true,goal:'Preview',vision:{
    decide(input){
      calls.push('decide');
      assert.deepEqual(input,{png:before,goal:'Preview',width:60,height:32});
      page.onDecide?.();
      return action;
    },
    verify({after:png}){calls.push('verify');return png.equals(after);}
  }});
  const notice=(id='first',token=page.token,allowLocal=false)=>host.notice({id,token,allowLocal});
  const follow=(...events)=>driver.follow({scope,next:()=>events.shift()??null,maxSteps:3,timeoutMs:5000});
  return {page,driver,calls,notice,follow};
}

test('a synchronous notice adds no screenshot to an ordinary single step',async t=>{
  const single=fixture(t),stream=fixture(t);
  assert.equal((await single.driver.run({scope})).status,'selected');
  const event=stream.notice();
  assert.deepEqual(Object.keys(event).sort(),['allowLocal','id','version']);
  assert.deepEqual([event.id,event.allowLocal],['first',false]);
  assert.ok(!JSON.stringify(event).includes(stream.page.token));
  assert.deepEqual(stream.calls,[]);
  const result=await stream.follow(event);
  assert.deepEqual([result.status,result.selected],['done',1]);
  assert.deepEqual(stream.calls,single.calls);
  assert.deepEqual(stream.calls,['image','decide','image',[13,12],'image','verify','image']);
});

test('wrong and expired tokens block even the first agent decision',async t=>{
  for(const wrong of [true,false]){
    const {page,notice,follow,calls}=fixture(t);
    const event=notice('first',wrong?'different-epoch':page.token);
    if(!wrong)page.token='private-epoch-two';
    const result=await follow(event);
    assert.deepEqual([result.status,result.reason,result.attempts],['handoff','stale-version',0]);
    assert.deepEqual(calls,['image']);
  }
});

test('a notice is bound to one host even with identical pixels, scope and token',async t=>{
  const a=fixture(t),b=fixture(t);
  const result=await b.follow(a.notice());
  assert.deepEqual([result.status,result.reason,result.attempts],['handoff','stale-version',0]);
  assert.deepEqual(b.calls,['image']);
});

test('editing the ID or local grant invalidates a notice before any agent decision',async t=>{
  for(const editID of [true,false]){
    const {page,notice,follow,calls}=fixture(t);
    // Both alternatives are well-formed direct-mode inputs. Rejecting the
    // modified grant must depend on the notice, not direct-mode validation.
    const event=editID?{...notice(),id:'different'}:
      {...notice('first',page.token,true),allowLocal:false};
    const result=await follow(event);
    assert.deepEqual([result.status,result.reason,result.attempts],['handoff','stale-version',0]);
    assert.deepEqual(calls,['image']);
  }
});

test('a new ID cannot renew a spent image version within a stream',async t=>{
  // Replay either the original input or its accepted receipt.
  for(const replay of [before,after]){
    const {page,driver,notice,calls}=fixture(t);
    let first=true;
    function next(){
      if(first){first=false;return notice();}
      page.pixels=replay;
      return notice('different');
    }
    const result=await driver.follow({scope,next,maxSteps:2,timeoutMs:5000});
    assert.deepEqual([result.status,result.reason,result.attempts,result.selected],['handoff','stale-version',1,1]);
    assert.equal(calls.filter(call=>call==='decide').length,1);
    assert.equal(calls.filter(Array.isArray).length,1);
  }
});

test('an unchanged token cannot skip the exact image check before dispatch',async t=>{
  const {page,notice,follow,calls}=fixture(t);
  page.onDecide=()=>{page.pixels=after;};
  const result=await follow(notice());
  assert.deepEqual([result.status,result.selected],['inspect',0]);
  assert.deepEqual(calls,['image','decide','image']);
});
