'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createScreenSequence}=require('../screen-sequence.cjs');

const W=128,H=72,N=W*H*4;
function color(r,g=r,b=r){
  const frame=new Uint8Array(N);
  for(let k=0;k<N;k+=4){
    frame[k]=r;frame[k+1]=g;frame[k+2]=b;frame[k+3]=255;
  }
  return frame;
}
const A=color(0),B=color(64),C=color(128),D=color(192);

// Every time on this clock is synthetic. No capture, model or wall timer.
function stream(){
  const seq=createScreenSequence();
  let at=-100;
  function add(rgba,dt=100){return seq.observe({atMs:at+=dt,rgba});}
  function hold(rgba){add(rgba);add(rgba);add(rgba);return add(rgba);}
  return {...seq,add,hold};
}
function forecast(){
  const s=stream();
  for(const frame of [A,B,C,A,B,C,A]) {
    const t=s.hold(frame);
    assert.equal(t.next,null);
    assert.equal(t.event.verdict,'none');
  }
  const last=s.hold(B);
  assert.deepEqual([last.event.expected,last.event.verdict,last.next,last.event.order,last.event.support],
    [null,'none',3,2,2]);
  return s;
}

test('a stable event requires both four samples and 300 ms, and does not repeat while held',()=>{
  const s=stream();
  assert.equal(s.add(A).status,'moving');
  assert.equal(s.add(A,150).status,'moving');
  assert.equal(s.add(A,150).status,'moving');
  const t=s.add(A,1);
  assert.deepEqual(t,{status:'stable',atMs:301,holdMs:301,id:1,next:null,event:{
    index:1,atMs:301,startMs:0,id:1,from:null,novel:true,expected:null,verdict:'none',next:null,support:0,order:0
  }});
  assert(Object.isFrozen(t)&&Object.isFrozen(t.event)&&Object.isFrozen(s.totals()));
  assert.equal(s.add(A,250).event,null);
  s.add(B);s.add(B);s.add(B);
  assert.equal(s.add(B,99).status,'moving');
  const next=s.add(B,1);
  assert.deepEqual([next.status,next.holdMs,next.event.from,next.id],['stable',300,1,2]);
  assert.deepEqual(s.totals(),{frames:10,states:2,events:2,edges:1,hits:0,misses:0,breaks:0,rejected:0});
});

test('the window and remembered views own their bytes and do not follow gradual drift',()=>{
  const s=stream(),buffer=new Uint8ClampedArray(A);
  for(const gray of [0,2,4]){buffer.set(color(gray));s.add(buffer);}
  buffer.set(color(6));
  const reset=s.add(buffer);
  assert.equal(reset.status,'moving');
  assert.equal(reset.holdMs,0);
  s.add(buffer);s.add(buffer);
  assert.equal(s.add(buffer).id,1);
  buffer.set(C);
  assert.equal(s.hold(buffer).id,2);
  buffer.set(color(6));
  const old=s.hold(buffer);
  assert.equal(old.id,1);
  assert.equal(old.event.novel,false);
});

test('global, 4-by-4 local and isolated channel thresholds all apply at the raster edges',()=>{
  function drift(frame){const s=stream();s.hold(A);return s.add(frame).status;}
  assert.equal(drift(color(4)),'stable');
  assert.equal(drift(color(5)),'moving');
  const patch=A.slice();
  for(const value of [12,13]){
    for(let y=H-4;y<H;y++)for(let x=W-4;x<W;x++)patch[(y*W+x)*4+1]=value;
    assert.equal(drift(patch),value===12?'stable':'moving');
  }
  const pixel=A.slice();
  pixel[N-2]=64;assert.equal(drift(pixel),'stable');
  pixel[N-2]=65;assert.equal(drift(pixel),'moving');
});

test('malformed or shared rasters and nonmonotone times cannot advance the clock or clear memory',()=>{
  const s=createScreenSequence();
  const frame=atMs=>s.observe({atMs,rgba:A});
  frame(0);frame(100);frame(200);
  const prior=s.totals();
  for(const t of [200,100,-1,0.2,Infinity,NaN,'300',null,Number.MAX_SAFE_INTEGER+1])
    assert.throws(()=>frame(t),/nonmonotone-time/);
  for(const rgba of [null,[],new Uint16Array(N/2),new Uint8Array(N+1),A.subarray(4),
    new Uint8ClampedArray(new SharedArrayBuffer(N))])
    assert.throws(()=>s.observe({atMs:1000,rgba}),/invalid-raster/);
  const transparent=A.slice();transparent[N-1]=254;
  assert.throws(()=>s.observe({atMs:1000,rgba:transparent}),/nonopaque-raster/);
  assert.deepEqual(s.totals(),prior);
  assert.equal(frame(300).event.id,1);
  s.gap();
  assert.throws(()=>frame(300),/nonmonotone-time/);
});

test('a brief flash hides the pending prediction but cannot train, settle or duplicate it',()=>{
  const s=forecast();
  for(let k=0;k<3;k++){
    const t=s.add(D);
    assert.deepEqual([t.status,t.id,t.next,t.event],['moving',null,null,null]);
  }
  const same=s.hold(B);
  assert.deepEqual([same.id,same.next,same.event],[2,3,null]);
  assert.deepEqual(s.totals(),{frames:39,states:3,events:8,edges:7,hits:0,misses:0,breaks:0,rejected:0});
  const actual=s.hold(C).event;
  assert.deepEqual([actual.from,actual.expected,actual.id,actual.verdict],[2,3,3,'hit']);
  assert.equal(s.totals().hits,1);
});

test('a surprising stable successor is scored once then vetoes the conflicting pair',()=>{
  const s=forecast(),wrong=s.hold(D).event;
  assert.deepEqual([wrong.expected,wrong.id,wrong.verdict,wrong.novel],[3,4,'miss',true]);
  assert.equal(s.hold(D).event,null);
  s.hold(A);
  const again=s.hold(B).event;
  assert.deepEqual([again.next,again.support,again.order],[null,2,0]);
  assert.equal(s.hold(C).event.verdict,'none');
  assert.deepEqual([s.totals().hits,s.totals().misses],[0,1]);
});

test('a manual gap, a missing capture or two seconds of motion cancels unsettled forecasts once',()=>{
  for(const mode of ['manual','capture','motion']){
    const s=forecast();
    if(mode==='manual'){s.gap();s.gap();}
    if(mode==='capture')assert.equal(s.add(C,251).status,'moving');
    if(mode==='motion'){
      for(let k=0;k<20;k++)assert.equal(s.add(k%2?D:C).status,'moving');
      assert.equal(s.totals().breaks,0);
      s.add(C);
      assert.equal(s.totals().breaks,1);
      s.add(D);s.add(C);s.add(D);
    }
    let t;
    if(mode==='capture'){s.add(C);s.add(C);t=s.add(C);}
    else t=s.hold(C);
    assert.deepEqual([t.event.from,t.event.id,t.event.expected,t.event.verdict],[null,3,null,'none']);
    assert.deepEqual([s.totals().breaks,s.totals().edges,s.totals().hits],[1,7,0]);
    s.gap();
    const remembered=s.hold(A).event;
    assert.deepEqual([remembered.next,remembered.order,remembered.support],[2,1,3]);
  }
});

test('a new window matching two views or only one endpoint leaves a gap, never a nearest match',()=>{
  const s=stream();
  s.hold(A);s.hold(color(8));
  s.add(D); // Leave the last stable window before presenting the midpoint.
  const t=s.hold(color(4));
  assert.deepEqual([t.status,t.id,t.next,t.event],['uncertain',null,null,null]);
  assert.equal(s.hold(color(4)).status,'uncertain');
  assert.deepEqual([s.totals().states,s.totals().rejected,s.totals().breaks],[2,1,1]);
  s.add(D);
  const old=s.hold(A).event;
  assert.deepEqual([old.id,old.from,old.novel],[1,null,false]);
  s.add(D);
  s.add(color(3));s.add(color(3));s.add(color(3));
  assert.equal(s.add(color(5)).status,'uncertain');
  assert.equal(s.totals().rejected,2);
});

test('the 65th distinct view is refused and the first and last IDs remain intact',()=>{
  const s=stream();
  const tile=i=>color(16*(i%8),16*Math.floor(i/8),0);
  for(let i=0;i<64;i++)assert.equal(s.hold(tile(i)).id,i+1);
  const extra=s.hold(tile(64));
  assert.deepEqual([extra.status,extra.event,extra.next],['uncertain',null,null]);
  assert.deepEqual(s.totals(),{frames:260,states:64,events:64,edges:63,hits:0,misses:0,breaks:1,rejected:1});
  const back=s.hold(tile(0)).event;
  assert.deepEqual([back.id,back.novel,back.from],[1,false,null]);
  assert.equal(s.hold(tile(63)).id,64);
  assert.equal(s.totals().states,64);
});
