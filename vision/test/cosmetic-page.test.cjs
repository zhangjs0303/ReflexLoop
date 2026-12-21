'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {createPixelPage}=require('../pixel-web.cjs');
const {encodePlane}=require('../highlight.cjs');

// A small decoration has two variable pixels. The fourth combination
// uses known colours at both pixels but has never occurred as a whole.
const phases=[[0,0],[255,0],[0,255],[255,255]];
const click={op:'click',x:18,y:14};
function fixture(){
  const page=new EventEmitter(),main={},taps=[],frames=[];
  const width=32,height=24;
  const state={token:1,owner:'one',cycle:[0,1,2],ack:true};
  const options={page,context:'reversible-preview',reversibleSurface:true,
    cosmetic:{x:2,y:2,width:6,height:4},
    authorize:async()=>String(state.token),authority:()=>state.owner};
  page.isClosed=()=>false;
  page.mainFrame=()=>main;
  page.viewportSize=()=>({width,height});
  page.screenshot=async()=>{
    const phase=state.cycle[frames.length%state.cycle.length];
    const pixels=Buffer.alloc(width*height*3,64);
    function put(x,y,v){pixels[(y*width+x)*3]=v;}
    put(2,2,phases[phase][0]);
    put(7,5,phases[phase][1]);
    if(taps.length)put(click.x,click.y,220);
    if(state.fault)put(...state.fault,65);
    const png=encodePlane({width,height,pixels}).png;
    frames.push({phase,png});
    state.duringCapture?.();
    return png;
  };
  page.mouse={click:async(x,y)=>{
    taps.push([x,y]);
    if(state.ack)state.token++;
  }};
  return {options,page,state,taps,frames};
}

test('cosmetic calibration observes two passes including holds and allows a new phase at dispatch',async t=>{
  const {options,state,taps,frames}=fixture();
  state.cycle=[0,0,1,1,2,0,1,2];
  const host=createPixelPage(options);
  t.after(host.close);
  await assert.rejects(async()=>host.capture());
  const {phases,points}=await host.calibrate();
  assert.deepEqual([phases,points],[3,2]);
  assert.deepEqual(frames.map(f=>f.phase).filter((v,i,a)=>i===0||v!==a[i-1]),[0,1,2,0,1,2,0]);
  await assert.rejects(async()=>host.calibrate());
  state.cycle=[0,1,2];
  const first=await host.capture(),pinned=await host.capture();
  assert.deepEqual(first,pinned);
  const a=frames.at(-1);
  const after=await host.act(pinned,click);
  const b=frames.at(-2);
  assert.notEqual(a.phase,b.phase);
  assert.ok(!a.png.equals(b.png));
  assert.deepEqual(taps,[[18,14]]);
  assert.notEqual(after.version,pinned.version);
  assert.ok(!after.png.equals(pinned.png));
  await assert.rejects(async()=>host.act(pinned,click));
  assert.equal(taps.length,1);
});

test('cosmetic mode rejects recurringPaint combinations and oversized or out-of-bounds grants',async()=>{
  for(const extra of [{recurringPaint:true},{authority:undefined},{cosmetic:{x:0,y:0,width:32,height:6}},
    {cosmetic:{x:31,y:2,width:2,height:1}}]){
    const {options,taps}=fixture();
    await assert.rejects(async()=>{
      const host=createPixelPage({...options,...extra});
      try{await host.calibrate();}finally{host.close();}
    });
    assert.equal(taps.length,0);
  }
});

test('a repeated sequence grants no exception without stable authority and containment',async()=>{
  for(const scenario of ['outside','order','token','owner','cancel']){
    const {options,state,taps,frames}=fixture();
    const abort=new AbortController();
    const host=createPixelPage(options);
    if(scenario==='order')state.cycle=[0,1,2,0,2,1];
    state.duringCapture=()=>{
      if(scenario==='outside')state.fault=frames.length%3===0?null:[8,2];
      if(frames.length!==3)return;
      if(scenario==='token')state.token++;
      if(scenario==='owner')state.owner='two';
      if(scenario==='cancel')abort.abort();
    };
    try{
      await assert.rejects(async()=>host.calibrate({signal:abort.signal}),scenario);
      await assert.rejects(async()=>host.capture(),scenario);
      assert.equal(taps.length,0,scenario);
    }finally{host.close();}
  }
});

test('unchanged default and recurringPaint both reject an animated final screenshot',async()=>{
  for(const recurringPaint of [false,true]){
    const {options,taps}=fixture();
    delete options.cosmetic;
    const host=createPixelPage({...options,recurringPaint});
    try{
      const pin=await host.capture();
      await assert.rejects(async()=>host.act(pin,click));
      assert.equal(taps.length,0);
    }finally{host.close();}
  }
});

for(const [name,change] of [
  ['unseen combination',({state})=>{state.cycle=[3];}],
  ['one pixel on the target',({state})=>{state.fault=[18,14];}],
  ['one static pixel inside the grant',({state})=>{state.fault=[4,3];}],
  ['point on a learned pixel',({action})=>{action.x=7;action.y=5;}],
  ['point on a static pixel in the grant',({action})=>{action.x=4;action.y=3;}],
  ['changed semantic token',({state})=>{state.token++;}],
  ['authority revoked during capture',({state})=>{state.duringCapture=()=>{state.owner='two';};}],
  ['grant lost during capture',({state})=>{state.duringCapture=()=>{state.token++;};}],
  ['popup during capture',({state,page})=>{state.duringCapture=()=>page.emit('popup');}],
  ['abort during capture',({state,abort})=>{state.duringCapture=()=>abort.abort();}],
  ['abort at commit',({args,abort})=>{args.commit=()=>{abort.abort();return true;};}]
]){
  test('cosmetic guard rejects '+name+' without sending input',async t=>{
    const ctx=fixture(),host=createPixelPage(ctx.options);
    t.after(host.close);
    await host.calibrate();
    const pin=await host.capture(),action={...click};
    const abort=new AbortController(),args={signal:abort.signal};
    change({...ctx,action,abort,args});
    await assert.rejects(async()=>host.act(pin,action,args));
    ctx.state.duringCapture=null;
    ctx.state.cycle=[0,1,2];
    ctx.state.fault=null;
    await assert.rejects(async()=>host.act(pin,click));
    assert.deepEqual(ctx.taps,[]);
  });
}

test('changed readback pixels without a new epoch do not authorize retry',async t=>{
  const {options,state,taps}=fixture(),host=createPixelPage(options);
  t.after(host.close);
  await host.calibrate();
  const pin=await host.capture();
  state.ack=false;
  await assert.rejects(async()=>host.act(pin,click));
  state.ack=true;
  await assert.rejects(async()=>host.act(pin,click));
  assert.deepEqual(taps,[[18,14]]);
});

test('a cosmetic grant cannot first calibrate under a different owner or document',async()=>{
  for(const fault of ['owner','navigation']){
    const {options,page,state,taps,frames}=fixture();
    const host=createPixelPage(options);
    try{
      if(fault==='owner')state.owner='two';
      else page.emit('framenavigated');
      await assert.rejects(host.calibrate(),{code:'cosmetic-grant-expired'});
      assert.deepEqual(frames,[]);
      assert.deepEqual(taps,[]);
    }finally{host.close();}
  }
});

test('a custom commit cannot change the account, viewport, pinned PNG or point before dispatch',async()=>{
  for(const fault of ['owner','size','pin','point']){
    const {options,page,state,taps}=fixture(),host=createPixelPage(options);
    try{
      await host.calibrate();
      const pin=await host.capture(),action={...click};
      await assert.rejects(host.act(pin,action,{commit(){
        if(fault==='owner')state.owner='two';
        if(fault==='size')page.viewportSize=()=>({width:31,height:24});
        if(fault==='pin')pin.png.fill(0);
        if(fault==='point')action.y=8;
        return true;
      }}));
      assert.deepEqual(taps,[]);
    }finally{host.close();}
  }
});

test('time charged to the last synchronous page guard cannot escape the dispatch limit',async t=>{
  const {performance}=require('node:perf_hooks');
  const {armDispatch}=require('../dispatch-window.cjs');
  const descriptor=Object.getOwnPropertyDescriptor(performance,'now');
  let now=1;
  Object.defineProperty(performance,'now',{configurable:true,value:()=>now});
  t.after(()=>{if(descriptor)Object.defineProperty(performance,'now',descriptor);else delete performance.now;});
  const {options,taps}=fixture();
  let late=false,expired=false;
  const host=createPixelPage({...options,authority:()=>{if(late)now=101;return 'one';}});
  t.after(host.close);
  await host.calibrate();
  const pin=await host.capture();
  const signal=new AbortController().signal;
  const win=armDispatch({start:0,deadline:1000,guard(){},signal,expireDispatch(){expired=true;}},100);
  try{
    await assert.rejects(win.dispatch(commit=>host.act(pin,click,{signal,commit}),()=>{late=true;}),
      /dispatch-expired/);
    assert.equal(expired,true);
    assert.deepEqual(taps,[]);
  }finally{assert.deepEqual(win.close(),{expired:true,limitMs:100,committedMs:null});}
});
