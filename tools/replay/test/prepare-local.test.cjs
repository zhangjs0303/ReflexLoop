'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {setImmediate:turn,setTimeout:delay}=require('node:timers/promises');
const {createLocalPreparation}=require('../prepare-local.cjs');
const {encodePlane}=require('../../cue-choice/sdk.cjs');

function view(gray,detail=false){
  const rgba=new Uint8ClampedArray(128*72*4).fill(gray);
  for(let i=3;i<rgba.length;i+=4)rgba[i]=255;
  const width=256,height=144,pixels=Buffer.alloc(width*height*3,gray);
  if(detail)pixels[0]++;
  return {rgba,png:encodePlane({width,height,pixels}).png};
}
const [A,B,C,D]=[0,65,130,195].map(v=>view(v));
function stream(t,prepare,settings={}){
  const api=createLocalPreparation({prepare,...settings});
  t.after(api.close);
  let at=-100;
  const add=(v,dt=100)=>api.observe({...v,atMs:at+=dt});
  const hold=v=>{add(v);add(v);add(v);return add(v);};
  function warm(){
    for(const v of [A,B,C,A,B,C,A]){
      const r=hold(v);
      assert.equal(r.scheduled,false);
      assert.equal(r.prepared,null);
    }
    const result=hold(B);
    assert.equal(result.next,3);
    return result;
  }
  return {...api,add,hold,warm};
}
test('only the next newly confirmed exact PNG can consume the privately prepared observation',async t=>{
  const data={words:['alpha']},seen=[],scratch=[];
  const s=stream(t,async (png,{signal})=>{
    assert.equal(signal.aborted,false);
    scratch.push(png);seen.push(Buffer.from(png));
    return data;
  });
  const forecast=s.warm();
  assert.ok(forecast.scheduled);
  assert.equal(forecast.prepared,null);
  assert.equal(seen.length,0);
  await turn();
  assert.equal(s.stats().ready,1);
  assert.deepEqual(seen,[C.png]);
  assert.notEqual(scratch[0],C.png);
  assert.ok(scratch[0].every(byte=>byte===0));
  data.words[0]='changed';
  assert.equal(s.add(B).prepared,null);
  for(let k=0;k<3;k++)assert.equal(s.add(C).prepared,null);
  const result=s.add(C);
  assert.equal(result.event.verdict,'hit');
  assert.deepEqual(result.prepared,{words:['alpha']});
  assert.equal(s.add(C).prepared,null);
  assert.equal(s.stats().used,1);
  assert.equal(result.scheduled,true);
  await turn();
  assert.deepEqual(seen,[C.png,A.png]);
  assert.deepEqual(s.hold(A).prepared,{words:['changed']});
});
test('a single full-frame channel change vetoes reuse even on the same thumbnail and prediction',async t=>{
  const s=stream(t,()=>({local:true}));
  s.warm();await turn();
  const changed=view(130,true);
  assert.deepEqual(changed.rgba,C.rgba);
  const result=s.hold(changed);
  assert.equal(result.event.verdict,'hit');
  assert.equal(result.prepared,null);
  assert.equal(s.stats().used,0);
  assert.equal(s.stats().discarded,1);
});
test('a new branch invalidates old work even when the original context appears again',async t=>{
  const s=stream(t,()=>true);
  s.warm();await turn();
  const wrong=s.hold(D);
  assert.equal(wrong.event.verdict,'miss');
  assert.equal(wrong.prepared,null);
  s.hold(A);
  assert.equal(s.hold(B).scheduled,false);
  assert.equal(s.hold(C).prepared,null);
  assert.equal(s.stats().used,0);
});
test('explicit gaps, missing samples and long motion sever speculation and clear full frames',async t=>{
  for(const kind of ['manual','capture','motion']){
    const s=stream(t,()=>true);
    s.warm();await turn();
    if(kind==='manual')s.gap();
    if(kind==='capture')s.add(C,251);
    if(kind==='motion')for(let n=0;n<=20;n++)s.add(n%2?D:C);
    assert.equal(s.stats().bytes,0);
    const result=kind==='manual'?s.hold(C):(s.add(C),s.add(C),s.add(C));
    assert.equal(result.event.from,null);
    assert.equal(result.prepared,null);
    s.close();
  }
});
test('a slow callback is aborted at the event and cannot queue, overlap or become a late hit',async t=>{
  let resolve,signal,starts=0;
  const s=stream(t,(_,options)=>{
    starts++;signal=options.signal;
    return new Promise(r=>{resolve=r;});
  });
  s.warm();await turn();
  assert.equal(signal.aborted,false);
  const arrived=s.hold(C);
  assert.equal(arrived.prepared,null);
  assert.equal(signal.aborted,true);
  assert.equal(arrived.scheduled,false);
  assert.equal(s.stats().busy,true);
  assert.equal(s.hold(A).scheduled,false);
  assert.equal(s.stats().skippedBusy,2);
  resolve({late:true});await turn();
  assert.equal(starts,1);
  assert.equal(s.stats().busy,false);
  assert.equal(s.stats().ready,0);
  assert.equal(s.stats().errors,0);
  assert.equal(s.hold(B).scheduled,true);
  await turn();
  assert.equal(starts,2);
  s.close();
  assert.equal(signal.aborted,true);
  assert.equal(s.stats().bytes,0);
  resolve({late:true});await turn();
  assert.equal(s.stats().ready,0);
  assert.throws(()=>s.add(C),/closed/);
});
test('expiry is enforced on the capture timeline and on idle wall time',async t=>{
  const s=stream(t,()=>true,{ttlMs:400});
  s.warm();await turn();
  assert.equal(s.stats().ready,1);
  assert.equal(s.hold(C).prepared,null);
  assert.equal(s.stats().discarded,1);
  const idle=stream(t,()=>true,{ttlMs:10});
  idle.warm();
  await delay(25);
  assert.equal(idle.stats().discarded,1);
  assert.equal(idle.hold(C).prepared,null);
});
test('history expires independently even if the same view remains on screen',async t=>{
  const s=stream(t,()=>true);
  s.warm();await turn();
  for(let k=0;k<120;k++)s.add(B,250);
  assert.equal(s.stats().templates,0);
  assert.equal(s.stats().bytes,0);
  const arrival=s.hold(C);
  assert.equal(arrival.event.verdict,'hit');
  assert.equal(arrival.prepared,null);
  assert.equal(arrival.scheduled,false);
});
test('a cancelled dispatch never calls the worker, and invalid frames discard the stream',async t=>{
  let calls=0;
  const s=stream(t,()=>++calls);
  s.warm();s.gap();
  assert.equal(s.stats().busy,false);
  await turn();
  assert.equal(calls,0);
  assert.equal(s.stats().busy,false);
  assert.equal(s.stats().bytes,0);
  assert.throws(()=>s.hold({...C,png:Buffer.alloc(128)}),/bad-png/);
  assert.equal(s.hold(C).event.index,1);
  assert.throws(()=>s.add({...A,png:Buffer.from(new SharedArrayBuffer(128))}),/invalid-frame-png/);
  assert.equal(s.stats().bytes,0);
});
test('a malformed thumbnail, timestamp or new stable PNG retires ready and running jobs',async t=>{
  for(const kind of ['ready','running']){
    for(const fault of ['alpha','shape','clock','png']){
      let signal,release;
      const s=stream(t,(png,opts)=>{
        signal=opts.signal;
        if(kind==='ready')return true;
        return new Promise(resolve=>{release=resolve;});
      });
      s.warm();await turn();
      const bad=view(130);
      if(fault==='alpha')bad.rgba[3]=1;
      if(fault==='shape')bad.rgba=new Uint8Array(10);
      if(fault==='png')bad.png[33]^=1;
      if(fault==='clock')assert.throws(()=>s.add(bad,0),/nonmonotone/);
      else assert.throws(()=>s.hold(bad),/raster|bad-png/);
      assert.equal(s.stats().bytes,0);
      assert.equal(s.stats().discarded,1);
      if(kind==='running'){
        assert.ok(signal.aborted);release(true);await turn();
      }
      const first=s.hold(C);
      assert.equal(first.event.index,1);
      assert.equal(first.prepared,null);
      s.close();
    }
  }
});
test('synchronous retirement during abort cannot revive a session or leave cached bytes',async t=>{
  for(const action of ['close','gap']){
    let release,scratch;
    const s=stream(t,(png,{signal})=>{
      scratch=png;
      signal.addEventListener('abort',()=>s[action](),{once:true});
      return new Promise(resolve=>{release=resolve;});
    });
    s.warm();await turn();
    assert.throws(()=>s.hold(C),/preparation-interrupted/);
    assert.equal(s.stats().bytes,0);
    assert.equal(s.stats().templates,0);
    assert.ok(scratch.every(byte=>byte===0));
    release(true);await turn();
    assert.equal(s.stats().busy,false);
    assert.equal(s.stats().used,0);
    assert.equal(s.stats().ready,0);
    if(action==='close')assert.throws(()=>s.add(C),/closed/);
    else assert.equal(s.hold(C).event.from,null);
  }
});
test('the combined resident cache, individual PNG and answer budgets are independent',async t=>{
  const tiny=stream(t,()=>true,{maxBytes:1});
  assert.equal(tiny.warm().scheduled,false);
  assert.equal(tiny.stats().bytes,0);
  assert.throws(()=>tiny.add({...A,png:Buffer.alloc(8388609)}),/invalid-frame-png/);
  const cap=A.png.length+B.png.length+C.png.length;
  const s=stream(t,()=>('x'.repeat(cap)),{maxBytes:cap});
  assert.equal(s.warm().scheduled,true);
  assert.equal(s.stats().bytes,cap);
  await turn();
  assert.ok(s.stats().bytes<=cap);
  assert.equal(s.stats().ready,0);
  assert.equal(s.hold(C).prepared,null);
  for(const bad of [()=>('x'.repeat(1048576)),()=>NaN,()=>({a:undefined}),()=>{throw Error('failed');},
    async()=>{throw Error('rejected');},png=>{png.fill(0);return true;}]){
    const x=stream(t,bad);
    x.warm();await turn();
    assert.equal(x.stats().errors,1);
    assert.equal(x.stats().ready,0);
    assert.equal(x.hold(C).prepared,null);
    x.close();
  }
});
