'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {EventEmitter}=require('node:events');
const {performance}=require('node:perf_hooks');
const {createPixelPage,encodePlane}=require('../sdk.cjs');
const {createSwitchPilot}=require('../switch-pilot.cjs');
const {learnSwitchMap}=require('../switch-map.cjs');

const width=212,height=160,names=['First','Second','Third'];
const center=i=>26+50*i;
function render(bits,noise){
  const pixels=Buffer.alloc(3*width*height,242);
  function fill(x,y,w,h,color){
    for(let j=y;j<y+h;j++)pixels.fill(color,3*(j*width+x),3*(j*width+x+w));
  }
  bits.forEach((state,i)=>{
    fill(19,center(i)-8,20,16,33+i);
    fill(140,center(i)-9,40,18,state?180:52);
    fill(state?166:144,center(i)-5,10,10,248);
  });
  if(noise)fill(55,1,1,1,241);
  return encodePlane({width,height,pixels}).png;
}
function scan(){
  return {width,height,lines:names.map((text,i)=>({text,confidence:1,x:19,y:center(i)-8,width:20,height:16}))};
}
function setup(t){
  const page=new EventEmitter(),frame={};
  const state={epoch:1,user:'a',bits:[0,0,0],approvals:0,picks:0,reviews:0,taps:[],reads:0,ocr:0};
  page.mainFrame=()=>frame;page.viewportSize=()=>({width,height});page.isClosed=()=>false;
  page.screenshot=async()=>{
    state.reads++;state.onRead?.();
    return render(state.bits,state.extra);
  };
  page.mouse={click:async(x,y)=>{
    state.taps.push([x,y]);
    const i=state.wrong?0:names.findIndex((_,n)=>center(n)===y);
    state.bits[i]^=1;state.epoch++;
    if(state.double)state.bits[(i+1)%3]^=1;
    if(state.pop)state.extra=true;
  }};
  const host=createPixelPage({page,context:'test-surface',reversibleSurface:true,
    authorize:()=>String(state.epoch),authority:()=>state.user});
  const pilot=createSwitchPilot({host,
    recognize(){
      state.ocr++;
      const result=scan();state.alter?.(result);
      return result;
    },
    async decide({text}){
      state.picks++;
      if(state.wait)await state.wait;
      return {op:'click',x:160,y:center(state.dissent?0:names.indexOf(text))};
    },
    review({text,on}){state.reviews++;return {text,from:!on,to:on,onlyTarget:!state.denied};},
    async permit({action,inventory}){
      state.approvals++;
      state.last=action;
      if(inventory)assert.ok(inventory.every(row=>!Object.hasOwn(row,'state')));
      return state.permission?state.permission():{allowed:true,uniformPolarity:true};
    }});
  t.after(()=>{pilot.close();host.close();});
  const run=(index,on,extra)=>pilot.run({text:names[index],on,allowLocal:true,...extra});
  async function teach(shadow=true){
    const a=await run(0,true);
    assert.equal(a.stage,'observed',JSON.stringify(a));
    const b=await run(0,false);
    assert.equal(b.stage,'shadow',JSON.stringify(b));
    if(shadow)assert.equal((await run(1,true)).stage,'active');
  }
  return {state,run,teach,pilot};
}
test('a round trip plus one held-out row learns a visual effect, including a no-input result',async t=>{
  const {state,pilot,teach,run}=setup(t);
  await teach();
  const on=await run(2,true);
  assert.deepEqual([on.status,on.route,on.dispatched],['changed','local',true]);
  const same=await run(2,true);
  assert.deepEqual([same.status,same.route,same.dispatched,state.last],['already','local',false,null]);
  const off=await run(2,false);
  assert.equal(off.status,'changed');
  assert.deepEqual(state.bits,[0,1,0]);
  assert.deepEqual([state.taps.length,state.picks,state.reviews,state.ocr],[5,3,3,1]);
  assert.equal(pilot.counts().localSkips,1);
});
test('another observation of the same row cannot approve transfer',async t=>{
  const {run,teach}=setup(t);
  await teach(false);
  for(const on of [true,false])assert.equal((await run(0,on)).stage,'shadow');
  assert.equal((await run(1,true)).stage,'active');
});
test('a local request can require an independent agent action again',async t=>{
  const {run,teach,state}=setup(t);
  await teach();
  assert.equal((await run(2,true,{allowLocal:false})).route,'agent');
  assert.equal(state.picks,4);
});
test('a teacher disagreement while observing another row prevents dispatch and drops the pair',async t=>{
  const {run,teach,state}=setup(t);
  await teach(false);state.dissent=true;
  const r=await run(2,true);
  assert.deepEqual([r.status,r.reason,state.taps.length,r.stage],
    ['handoff','switch-shadow-disagreement',2,'cold']);
});
test('failed independent review blocks the next click until inspection',async t=>{
  const {run,state,pilot}=setup(t);
  state.denied=true;
  const bad=await run(0,true);
  assert.equal(bad.status,'inspect');
  assert.equal((await run(1,true)).reason,'needs-reset');
  assert.equal(state.taps.length,1);
  pilot.forget();assert.equal(pilot.counts().stage,'cold');
});
for(const variant of ['wrong','double','pop']){
  test('local receipt with '+variant+' change is never counted or retried',async t=>{
    const {run,teach,state,pilot}=setup(t);
    await teach();state[variant]=true;
    const bad=await run(2,true);
    assert.deepEqual([bad.route,bad.status,bad.dispatched,bad.reason],['local','inspect',true,'switch-wrong-effect']);
    assert.equal((await run(2,true)).reason,'needs-reset');
    assert.equal(pilot.counts().localChanges,0);
    assert.equal(state.taps.length,4);
  });
}
for(const variant of ['denied','reverse','missing','epoch','account','one-pixel','cancel']){
  test('second permission fails closed for '+variant+' even after transfer',async t=>{
    const {run,teach,state}=setup(t);
    await teach();
    const initial=state.approvals,ctl=new AbortController();
    state.permission=()=>{
      if(state.approvals===initial+2){
        if(variant==='denied')return false;
        if(variant==='reverse')return {allowed:true,uniformPolarity:false};
        if(variant==='missing')return {allowed:true};
        if(variant==='epoch')state.epoch++;
        if(variant==='account')state.user='b';
        if(variant==='one-pixel')state.extra=true;
        if(variant==='cancel')ctl.abort();
      }
      return {allowed:true,uniformPolarity:true};
    };
    const r=await run(2,true,{signal:ctl.signal});
    assert.equal(r.dispatched,false);
    assert.ok(['handoff','inspect'].includes(r.status));
    assert.equal(state.taps.length,3);
    if(r.pendingHost)await new Promise(resolve=>setImmediate(resolve));
  });
}
test('a no-op still requires stable state through the final read',async t=>{
  const {run,teach,state}=setup(t);
  await teach();
  const n=state.approvals;
  state.permission=()=>{
    if(state.approvals===n+2)state.bits[1]=0;
    return {allowed:true,uniformPolarity:true};
  };
  const r=await run(1,true);
  assert.equal(r.status,'handoff');
  assert.equal(state.taps.length,3);
});
test('elapsed time during screenshot processing vetoes the teacher before data leaves',async t=>{
  const {run,state}=setup(t);
  const old=Object.getOwnPropertyDescriptor(performance,'now');
  let now=0,advance=false;
  Object.defineProperty(performance,'now',{configurable:true,value:()=>advance?now+=4:now});
  t.after(()=>{if(old)Object.defineProperty(performance,'now',old);else delete performance.now;});
  state.onRead=()=>{advance=true;};
  const r=await run(0,true,{dispatchWithinMs:5,timeoutMs:5000});
  advance=false;
  assert.equal(r.dispatch.expired,true);
  assert.equal(state.picks,0);
  if(r.pendingHost)await new Promise(resolve=>setImmediate(resolve));
});
test('a stale pre-OCR guard prevents dispatch of the image to the recognizer',async()=>{
  let requests=0;
  const a=render([0,1,0]),b=render([1,1,0]);
  const opts={before:a,changed:b,restored:a,recognize:()=>{requests++;return scan();}};
  const guard=()=>{throw Error('expired');};
  await assert.rejects(learnSwitchMap({...opts,guard}),/expired/);
  assert.equal(requests,0);
  const map=await learnSwitchMap(opts);
  await assert.rejects(map.read(render([0,1,0],true),{guard}),/expired/);
  assert.equal(requests,1);
  map.close();
});
test('a weak, missing, duplicate or mismatched OCR label cannot name a row',async()=>{
  const a=render([0,1,0]),b=render([1,1,0]);
  for(const mutate of [s=>s.lines.pop(),s=>s.lines[0].confidence=.89,
    s=>s.lines[0].text='Second',s=>s.lines[0].y+=10,s=>s.lines[0].x=3]){
    const result=scan();mutate(result);
    await assert.rejects(learnSwitchMap({before:a,changed:b,restored:a,recognize:()=>result}));
  }
  const m=await learnSwitchMap({before:a,changed:b,restored:a,recognize:scan});
  await assert.rejects(m.read(render([0,1,0],true)),/unknown-switch-panel/);
  assert.equal((await m.read(b)).rows[0].state,'B');
  m.close();
  await assert.rejects(m.read(a));
});
test('a receipt must use the original row from the exact pre-click screen',async()=>{
  const a=render([0,1,0]),b=render([1,1,0]);
  const m=await learnSwitchMap({before:a,changed:b,restored:a,recognize:scan});
  const fresh=await m.read(a);
  assert.equal(m.verify(a,b,fresh.rows[0]),true);
  assert.equal(m.verify(a,b,{...fresh.rows[0],text:'Third'}),false);
  assert.equal(m.verify(a,b,fresh.rows[2]),false);
  assert.equal(m.verify(render([0,1,1]),render([1,1,1]),fresh.rows[0]),false);
  m.close();
});
test('an outstanding decision holds the lock and cannot write after cancellation',async t=>{
  const {run,state,pilot}=setup(t);
  let release;
  state.wait=new Promise(resolve=>{release=resolve;});
  const ctl=new AbortController();
  const first=run(0,true,{signal:ctl.signal});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(state.picks,1);
  ctl.abort();
  const turn=await first;
  assert.equal(turn.pendingHost,true);
  assert.throws(()=>pilot.forget(),/already-running/);
  await assert.rejects(run(1,true),/already-running/);
  release();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(state.taps,[]);
  pilot.forget();
});
