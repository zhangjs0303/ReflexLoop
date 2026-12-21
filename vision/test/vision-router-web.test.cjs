'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {createPixelPage,isPixelHost,matchesNotice}=require('../pixel-web.cjs');
const {createVisionRouter,connectVision}=require('../index.cjs');
const {draw,click,pairs}=require('./visual-match.test.cjs');
const scope='private-scope',goal='private-goal';

function pageFixture(t){
  const main={},calls=[];
  const page=Object.assign(new EventEmitter(),{
    owner:'private-generation-a',token:'private-token',pixels:draw(0),
    mainFrame:()=>main,isClosed:()=>false,viewportSize:()=>({width:224,height:384}),
    async screenshot(){calls.push('image');page.onShot?.();return page.pixels;},
    mouse:{async click(x,y){
      calls.push([x,y]);page.onClick?.();
      page.pixels=draw(page.index??0,pairs[page.index??0][0]);
    }}
  });
  const options={page,context:'private-app',reversibleSurface:true,authorize:async()=>{
    page.onGrant?.();return page.token;
  },authority:()=>page.owner};
  const host=createPixelPage(options);
  t.after(()=>host.close());
  const input={scope,goal,id:'private-step',token:page.token,allowLocal:true};
  const task=patch=>host.task({...input,...patch});
  return {page,calls,host,input,task,options};
}

test('task is synchronous, exact and separate from the ordinary notice and raw frame',async t=>{
  const {host,input,task,calls}=pageFixture(t),other=pageFixture(t);
  const {id,token,allowLocal}=input;
  const legacy=host.notice({id,token,allowLocal}),entry=task(),event=entry.notice;
  assert.equal(isPixelHost(host),true);
  assert.equal(isPixelHost({...host}),false);
  assert.deepEqual(Object.keys(require('../pixel-web.cjs')),['createPixelPage']);
  assert.deepEqual(Object.keys(entry).sort(),['goal','notice']);
  assert.deepEqual(Object.keys(event).sort(),['allowLocal','id','version']);
  assert.ok(Object.isFrozen(entry)&&Object.isFrozen(event));
  assert.deepEqual([entry.goal,event.id,event.allowLocal],[goal,id,true]);
  assert.doesNotMatch(JSON.stringify(entry),/private-(generation|scope|token)/);
  assert.deepEqual(calls,[]);
  const shot=await host.capture();
  assert.equal(matchesNotice(host,shot,event,scope,goal),true);
  assert.equal(matchesNotice(host,shot,legacy),true);
  assert.equal(matchesNotice(host,shot,event),false);
  assert.equal(matchesNotice(host,shot,legacy,scope,goal),false);
  assert.equal(matchesNotice(host,shot,{...event,version:shot.version},scope,goal),false);
  assert.equal(matchesNotice(other.host,await other.host.capture(),event,scope,goal),false);
  for(const altered of [task({goal:'PRIVATE-goal'}).notice,task({scope:'other'}).notice,
    task({token:'old'}).notice,{...event,id:'other'},{...event,allowLocal:false}]){
    assert.equal(matchesNotice(host,shot,altered,scope,goal),false);
  }
  const next=await host.capture();
  assert.equal(matchesNotice(host,shot,event,scope,goal),false);
  assert.equal(matchesNotice(host,next,event,scope,goal),true);
});

test('a malformed grant cannot issue a task or evaluate an accessor',t=>{
  const {task,input,host}=pageFixture(t);
  for(const patch of [{goal:null},{scope:' '},{goal:'goal\nname'},{goal:'a'.repeat(1001)},
    {scope:'a'.repeat(1025)},{token:'a\u202eb'},{id:''},{allowLocal:1},{extra:'no'}]){
    assert.throws(()=>task(patch),{code:'invalid-pixel-task'});
  }
  let read=false;
  const accessor=Object.defineProperty({...input},'token',{get(){read=true;return input.token;}});
  assert.throws(()=>host.task(accessor),{code:'invalid-pixel-task'});
  assert.equal(read,false);
  host.close();
  assert.throws(()=>task(),{code:'invalid-pixel-task'});
});

test('identity rotation retires frames, sessions and both notice types even on unchanged pixels',async t=>{
  const {host,page,input,task,calls}=pageFixture(t);
  const {id,token,allowLocal}=input;
  const a=host.sessionKey,legacy=host.notice({id,token,allowLocal}),bound=task().notice;
  const shot=await host.capture();
  page.owner='private-generation-b';
  await assert.rejects(host.act(shot,click(1)),{code:'invalid-pixel-snapshot'});
  const b=host.sessionKey;
  assert.notEqual(b,a);
  page.owner='private-generation-a';
  const fresh=await host.capture();
  assert.notEqual(host.sessionKey,a);
  assert.notEqual(host.sessionKey,b);
  assert.notEqual(fresh.version,shot.version);
  assert.equal(matchesNotice(host,fresh,legacy),false);
  assert.equal(matchesNotice(host,fresh,bound,scope,goal),false);
  assert.equal(matchesNotice(host,fresh,task().notice,scope,goal),true);
  assert.deepEqual(calls,['image','image']);
});

test('invalid, asynchronous or throwing authority cannot revive even the same account',async t=>{
  const {host,page,task,calls,options}=pageFixture(t);
  for(const invalid of [null,undefined,false,1,'',' ','name\u200b',{},Promise.resolve('late')]){
    const shot=await host.capture(),old=host.sessionKey;
    page.owner=invalid;
    assert.throws(()=>task(),{code:'pixel-authority-denied'});
    await assert.rejects(host.capture(),{code:'pixel-authority-denied'});
    page.owner='private-generation-a';
    assert.notEqual(host.sessionKey,old);
    await assert.rejects(host.act(shot,click(1)),{code:'invalid-pixel-snapshot'});
  }
  assert.ok(calls.every(event=>event==='image'));
  host.close();
  for(const authority of [null,1,'account']){
    assert.throws(()=>createPixelPage({...options,authority}),{code:'bad-pixel-page'});
  }
  for(const authority of [async()=>'late',async()=>{throw Error('sensitive rejection');},
    ()=>{throw Error('sensitive failure');}]){
    assert.throws(()=>createPixelPage({...options,authority}),{message:'pixel-authority-denied'});
  }
  createPixelPage(options).close();
});

test('an identity change during grant, capture or the final reread blocks the mouse',async t=>{
  for(const event of ['onGrant','onShot']){
    const {page,host,calls}=pageFixture(t);
    const rotate=()=>{page.owner+='-changed';};
    page[event]=rotate;
    await assert.rejects(host.capture());
    page[event]=null;
    const shot=await host.capture();
    page[event]=rotate;
    await assert.rejects(host.act(shot,click(1)));
    assert.ok(calls.every(call=>call==='image'));
  }
  const {page,host,calls}=pageFixture(t);
  const shot=await host.capture();
  page.onClick=()=>{page.owner+='-changed';};
  await assert.rejects(host.act(shot,click(1)),{code:'pixel-input-unconfirmed'});
  assert.equal(calls.filter(Array.isArray).length,1);
});

function surface(t){
  const state=pageFixture(t),{page,calls,host}=state;
  const vision={
    decide(req){
      calls.push('decide');
      assert.equal(req.goal,goal);
      page.onDecide?.();
      return click(pairs[page.index??0][0]);
    },
    verify(){calls.push('review');return true;}
  };
  const options={host,vision,verifyLocal:()=>true,checkOutcome:({after})=>after.equals(page.pixels)};
  const router=createVisionRouter({...options,capacity:2,measure:true});
  const follow=next=>router.follow({scope,next,maxSteps:10,timeoutMs:5000});
  return {...state,options,follow};
}

test('web router requires its own exact task even if the current raw version is known',async t=>{
  for(const change of ['goal','scope','id','grant','token','legacy','raw','owner']){
    const {host,page,calls,input,task,follow}=surface(t);
    const {id,token,allowLocal}=input;
    let entry=task();
    if(change==='goal')entry={...entry,goal:'PRIVATE-goal'};
    if(change==='scope')entry=task({scope:'elsewhere'});
    if(change==='id')entry={...entry,notice:{...entry.notice,id:'new'}};
    if(change==='grant')entry={...entry,notice:{...entry.notice,allowLocal:false}};
    if(change==='token')page.token='new-token';
    if(change==='legacy')entry={goal,notice:host.notice({id,token,allowLocal})};
    if(change==='raw')entry={goal,notice:{id,version:(await host.capture()).version,allowLocal}};
    if(change==='owner')page.owner='other-generation';
    const result=await follow(()=>entry);
    assert.equal(result.status,'handoff',change);
    assert.ok(calls.every(call=>call==='image'),change);
  }
  const {task,options,calls}=surface(t);
  const legacy=connectVision({...options,goal});
  const result=await legacy.follow({scope,next:()=>task().notice,maxSteps:1,timeoutMs:5000});
  assert.equal(result.status,'handoff');
  assert.ok(calls.every(call=>call==='image'));
});

test('a new account cannot reuse an old local choice on the same pixels',async t=>{
  const {page,task,follow}=surface(t);
  let index=0;
  const show=i=>{
    page.index=i;page.pixels=draw(i);
    page.token='private-token-'+i;
    return task({id:'private-step-'+i,token:page.token});
  };
  const run=await follow(()=>index<6?show(index++):null);
  assert.equal(run.status,'done',run.reason);
  assert.deepEqual(run.steps.map(s=>s.route),['agent','agent','agent','agent','agent','local']);
  page.owner='other-generation';
  const fresh=await follow(()=>index++===6?show(5):null);
  assert.equal(fresh.status,'done',fresh.reason);
  assert.deepEqual(fresh.steps.map(s=>s.route),['agent']);
});

test('a change of account during the agent decision prevents dispatch',async t=>{
  const {page,calls,task,follow}=surface(t);
  page.onDecide=()=>{page.owner='other-generation';};
  const result=await follow(()=>task());
  assert.notEqual(result.status,'done');
  assert.equal(calls.filter(call=>call==='decide').length,1);
  assert.equal(calls.filter(Array.isArray).length,0);
});
