'use strict';
// Functional checks of the synthetic surface. Only the approved A opening
// and its recorded first successful move are needed. No external model.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {PNG}=require('pngjs');
const {openSurface}=require('../examples/teach/tiles-surface.cjs');
const {frame}=require('../examples/visual-transfer/vision.cjs');
const first=[2,6,3,6];
const options=present=>({variant:'A',seed:1101,present});
// The very first observation must work without a retry in the test.
const opening=surface=>surface.observe();
const lamp=png=>{
  const p=PNG.sync.read(png);
  assert.equal(p.width,1000);
  assert.equal(p.height,850);
  return p.data.readUIntBE((p.width*40+40)*4,3);
};

test('first observation presents one complete, unplayed frame on each layout',async()=>{
  for(const [variant,seed,x,y,n,s] of [
    ['A',1101,236,184,7,88],['B',1201,342,202,7,80],['C',1301,151,163,8,82]
  ]){
    const seen=[];
    const surface=await openSurface({variant,seed,present:png=>seen.push(png)});
    try{
      const sample=await surface.observe();
      assert.equal(seen.length,1);
      assert.deepEqual(seen[0],sample.png);
      assert.equal(lamp(sample.png),0xdddddd);
      assert.deepEqual(sample.view.geometry,{x,y,n,s});
      assert.deepEqual(frame(sample.png),sample.view);
      assert.equal(sample.view.colors.includes(0x242424),false);
    }finally{await surface.close()}
  }
});

test('reject stale, tampered, invalid or aborted moves before clicking',async t=>{
  const controller=new AbortController();
  let start,seenMotion=false,selected=false;
  const surface=await openSurface(options(async png=>{
    if(start&&!start.png.equals(png)){
      seenMotion=true;controller.abort();
      if(lamp(png)===0xffb343)selected=true;
    }
  }));
  t.after(()=>surface.close());
  const old=await opening(surface);
  start=await surface.observe();
  assert.equal(start.view.lamp,0xdddddd);
  assert.deepEqual(start.view.geometry,{x:236,y:184,n:7,s:88});
  assert.deepEqual(frame(start.png),start.view);
  await assert.rejects(surface.play(old,first),/Stale/);
  await assert.rejects(surface.play({...start},first),/Stale/);
  for(const action of [[0,1,1,1],[7,7,7,8],[1,1,1,1],[1,1,2,2],[1,1,1,3],[2,6,,6],[1,'1',1,2]]){
    await assert.rejects(surface.play(start,action),/cell/);
  }
  start.png[5]^=1;
  await assert.rejects(surface.play(start,first),/changed/);
  start.png[5]^=1;
  start.view.colors[0]^=1;
  await assert.rejects(surface.play(start,first),/changed/);
  start.view.colors[0]^=1;
  await assert.rejects(surface.play(start,first,AbortSignal.abort()),{name:'AbortError'});
  assert.equal(seenMotion,false);
  const pending=surface.play(start,first,controller.signal);
  await assert.rejects(surface.observe(),/busy/);
  await assert.rejects(surface.play(start,first),/busy/);
  await assert.rejects(pending,{name:'AbortError'});
  assert.equal(seenMotion,true);
  assert.equal(selected,false);
  assert.deepEqual((await surface.observe()).png,start.png);
});

test('recorded B6 to C6 yields the initial removal and its cascade, even after stop at selection',async t=>{
  const controller=new AbortController(),frames=[];
  let stalled=false;
  const surface=await openSurface(options(async png=>{
    frames.push(png);
    const light=lamp(png);
    if(light===0xffb343)controller.abort();
    // Simulate a display stalled throughout the first elimination. The
    // screenshot reader must still observe and retain that brief state.
    if(light===0x555555&&!stalled){
      stalled=true;await new Promise(resolve=>setTimeout(resolve,740));
    }
  }));
  t.after(()=>surface.close());
  const seen=await opening(surface);
  const action=first.slice();
  const pending=surface.play(seen,action,controller.signal);
  action.fill(0);
  const result=await pending;
  assert.deepEqual(result,{ok:true,cleared:7,learned:[{d:[-1,0],p:[0,-1],q:[0,-2],seed:1101}]});
  assert(controller.signal.aborted&&stalled);
  const states=frames.map(lamp),changes=states.filter((v,i)=>v!==states[i-1]);
  assert.deepEqual(changes,[0xdddddd,0xffb343,0x555555,0xd6ff3e,0x555555,0xd6ff3e,0x555555,0x44eecc]);
  assert(frames.some((png,i)=>states[i]===0xdddddd&&!png.equals(seen.png)));
  const holes=frames.filter((_,i)=>states[i]===0xd6ff3e&&states[i-1]!==states[i])
    .map(png=>frame(png,seen.view.geometry).colors.filter(v=>v===0x242424).length);
  assert.deepEqual(holes,[3,4]);
  await assert.rejects(surface.play(seen,first),/Stale/);
  const end=frames.at(-1);
  assert((await surface.observe()).png.equals(end));
  await Promise.all([surface.close(),surface.close()]);
  await assert.rejects(surface.observe(),/closed/);
});

for(const {scenario,point,stop,expected} of [
  {scenario:'move to a copied pixel point',point:[238,184],expected:[238,184]},
  {scenario:'stop on first removal',point:[238,184],stop:true},
  {scenario:'ignore a point beyond the last centre',point:[765,712]}
]){
  test('preparation after the first removal: '+scenario,async t=>{
    const owner=new AbortController(),probe=new AbortController();
    const frames=[],receipts=[];
    let probing=false;
    const surface=await openSurface(options(png=>{
      frames.push(png);
      if(probing)probe.abort();
    }));
    t.after(()=>surface.close());
    const seen=await opening(surface);
    const pending=surface.play(seen,first,owner.signal,png=>{
      receipts.push(png);
      if(stop)owner.abort();
    },point);
    point.fill(0);
    const result=await pending;
    const baseline={ok:true,cleared:7,learned:[{d:[-1,0],p:[0,-1],q:[0,-2],seed:1101}]};
    assert.deepEqual(result,expected?{...baseline,prepared:expected}:baseline);
    assert.equal(receipts.length,1);
    assert.deepEqual(receipts[0],frames.find(png=>lamp(png)===0xd6ff3e));
    assert.equal(frame(receipts[0],seen.view.geometry).colors.filter(v=>v===0x242424).length,3);
    await assert.rejects(surface.play(seen,first),/Stale/);
    const end=frames.at(-1),fresh=await surface.observe();
    assert.deepEqual(fresh.png,end);
    assert.equal(fresh.view.lamp,0x44eecc);

    // Stop a fresh glide before selection. The first of its two steps
    // shows the arrow halfway to A2 from the prepared point, or halfway
    // to B6 from the original C6 if no preparation occurred.
    frames.length=0;
    probing=true;
    const action=expected?[1,2,1,3]:first;
    await assert.rejects(surface.play(fresh,action,probe.signal),{name:'AbortError'});
    assert(frames.every(png=>lamp(png)===0x44eecc));
    const [x,y]=expected?[281,184]:[676,316];
    const ink=png=>PNG.sync.read(png).data.readUIntBE(4*((y+10)*1000+x+5),3);
    assert.notEqual(ink(end),0xffffff);
    assert.equal(ink(frames[0]),0xffffff);
    assert.deepEqual((await surface.observe()).png,end);
  });
}

test('an adjacent equal-colour pair is rejected by the visible game and cannot teach or prepare',async t=>{
  const surface=await openSurface(options(()=>{}));
  t.after(()=>surface.close());
  const seen=await opening(surface);
  assert.equal(seen.view.colors[7],seen.view.colors[14]);
  assert.deepEqual(await surface.play(seen,[2,1,3,1],undefined,assert.fail,[236,184]),
    {ok:false,cleared:0,learned:[]});
  const after=await surface.observe();
  assert.equal(after.view.lamp,0xff4985);
  assert.deepEqual(after.view.colors,seen.view.colors);
});

test('close interrupts a pending presentation without touching a foreground browser',async t=>{
  let started;
  const shown=new Promise(resolve=>{started=resolve});
  const surface=await openSurface(options(()=>{started();return new Promise(()=>{})}));
  t.after(()=>surface.close());
  const rejected=assert.rejects(opening(surface),/closed/);
  await shown;
  await Promise.all([surface.close(),rejected]);
});
