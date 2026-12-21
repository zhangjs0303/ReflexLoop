'use strict';
// Offline, reversible two-tile surface. No browser, OCR, account or model.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createCueRouter}=require('../index.cjs');
const {encodePlane,rgbPlane}=require('../sdk.cjs');
const width=96,height=68,goal='Choose the preview requested by the preceding cue.';
const pixel=(x,y)=>3*(width*y+x);
const png=pixels=>encodePlane({width,height,pixels}).png;
const center=r=>({op:'click',x:r.x+r.width/2,y:r.y+r.height/2});
const tone={Paper:42,Clay:130};
function fixture(){
  let t,version=0;
  const frame=()=>({png:Buffer.from(t.image),version});
  const host={
    context:'offline-preview',sessionKey:'one',guardedInput:true,reversibleSurface:true,
    capture(){
      t.last=frame();
      if(t.after&&t.fault==='readback')t.last.png=Buffer.from(t.before);
      return t.last;
    },
    next(pin){
      assert.equal(pin,t.last);
      t.image=t.before;version++;
      return frame();
    },
    act(pin,action,{commit}){
      t.attempts++;
      assert.equal(pin,t.last);
      if(t.fault==='revoke')host.sessionKey='replaced';
      commit();
      t.inputs.push({...action});
      const r=t.rows.find(box=>action.y>=box.y&&action.y<box.y+box.height);
      const pixels=rgbPlane(t.before).pixels;
      for(let y=r.y;y<r.y+r.height;y++)
        pixels.fill(219,pixel(r.x,y),pixel(r.x+r.width,y));
      if(t.fault==='outside')pixels[pixel(r.x+r.width,r.y)]--;
      if(t.fault==='inside')pixels[pixel(r.x+r.width-1,r.y)]--;
      t.image=png(pixels);t.after=true;version++;
      return frame();
    }
  };
  const router=createCueRouter({
    host,variantRecall:'label-or-slot',
    pauseLocal(){return t.pause;},
    readTargets(){
      t.reads++;
      if(t.reads===2&&t.fault==='inventory')t.rows[1].y++;
      return t.rows;
    },
    decide(view){
      t.teachers++;
      // The stub either follows an exact name or picks the first tile.
      // No prediction, route or training data is sent to the stub.
      assert.deepEqual(Object.keys(view).sort(),['cue','goal','height','png','width']);
      const first=rgbPlane(view.png).pixels[pixel(10,10)]===tone.Paper?'Paper':'Clay';
      return {op:'select',text:t.followName?'Paper':first};
    },
    checkOutcome({after,target,action}){
      t.checks++;
      // The application checks the intended tile's center independently.
      // A one-channel side effect elsewhere must still fail the image check.
      const expected=t.followName?t.rows.find(r=>r.text==='Paper'):t.rows[0];
      const p=center(expected);
      return target.text===expected.text&&action.x===p.x&&action.y===p.y&&
        rgbPlane(after).pixels[pixel(p.x,p.y)]===219&&t.fault!=='outcome';
    }
  });
  return async({swap=false,variant=0,followName=false,pause=false,fault}={})=>{
    const rows=(swap?['Clay','Paper']:['Paper','Clay']).map((text,i)=>
      ({text,x:8,y:6+i*32,width:80,height:24}));
    const list=Buffer.alloc(width*height*3,246);
    for(const r of rows)for(let y=r.y;y<r.y+r.height;y++)
      list.fill(tone[r.text],pixel(r.x,y),pixel(r.x+r.width,y));
    const cue=Buffer.alloc(list.length,75);cue[0]+=variant;
    version++;
    t={image:png(cue),before:png(list),rows,followName,pause,fault,inputs:[],
      attempts:0,checks:0,reads:0,teachers:0};
    t.result=await router.run({scope:'preview',goal,allowLocal:true});
    t.stats=router.counts();
    return t;
  };
}
function selected(t,mode,index=0){
  const local=mode==='local';
  assert.deepEqual([t.result.status,t.result.variantMode,t.result.route],
    ['selected',mode,local?'local':'agent'],JSON.stringify(t.result));
  assert.deepEqual([t.reads,t.teachers,t.attempts,t.checks],[2,local?0:1,1,1]);
  assert.deepEqual(t.inputs,[center(t.rows[index])]);
  assert.equal(t.result.dispatched,true);
}
async function train(run,variant=0){
  for(const mode of ['learn','shadow','shadow'])selected(await run({variant}),mode);
}
async function locked(run){
  const t=await run();
  assert.deepEqual([t.result.status,t.result.reason],['handoff','needs-reset']);
  assert.deepEqual([t.reads,t.teachers,t.attempts,t.inputs.length,t.checks],[0,0,0,0,0]);
}

test('a verified fixed-slot counterexample isolates one variant without affecting its one-pixel neighbor',async()=>{
  const run=fixture();
  await train(run,1);await train(run);
  const change=await run({swap:true});
  selected(change,'disambiguate');
  assert.ok(change.result.counterexample);
  assert.equal(change.result.ready,false);
  assert.deepEqual(change.stats.variants,{entries:2,conflicts:1,active:1});
  for(let i=0;i<10;i++)selected(await run({swap:i%2===0}),'conflict');
  selected(await run({variant:1}),'local');
});
test('the same verified label at a new location resolves the ambiguity without replaying old coordinates',async()=>{
  const run=fixture();
  await train(run);
  const moved=await run({swap:true,followName:true});
  selected(moved,'disambiguate',1);
  assert.equal(moved.result.moveConfirmed,true);
  assert.equal(moved.result.counterexample,false);
  selected(await run({swap:true,followName:true}),'local',1);
  selected(await run({followName:true}),'local');
});
test('a pause neither teaches nor dispatches locally even when the caller requests local execution',async()=>{
  const run=fixture();
  for(let i=0;i<4;i++){
    const held=await run({pause:true});
    selected(held,'paused');
    assert.equal(held.stats.variants.entries,0);
  }
  await train(run);
  selected(await run({pause:true}),'paused');
  const held=await run({swap:true,pause:true});
  selected(held,'paused');
  assert.deepEqual(held.stats.variants,{entries:1,conflicts:0,active:1});
  selected(await run(),'local');
  selected(await run({swap:true}),'disambiguate');
});
test('revoking the inventory or the session prevents a learned click and does not retry with the teacher',async()=>{
  for(const fault of ['inventory','revoke']){
    const run=fixture();await train(run);
    const t=await run({fault});
    assert.equal(t.result.reason,fault==='inventory'?'targets-changed':'authority-changed');
    assert.equal(t.result.dispatched,false);
    assert.deepEqual([t.teachers,t.attempts,t.inputs.length,t.checks],[0,Number(fault==='revoke'),0,0]);
    await locked(run);
  }
});
test('readback drift or rejection after dispatch requires inspection and never earns a completed local turn',async()=>{
  for(const fault of ['readback','outcome']){
    const run=fixture();await train(run);
    const t=await run({fault});
    assert.deepEqual([t.result.status,t.result.reason],
      ['inspect',fault==='readback'?'frame-changed':'outcome-rejected']);
    assert.deepEqual([t.teachers,t.attempts,t.inputs.length,t.checks],[0,1,1,1]);
    assert.equal(t.stats.localCompleted,0);
    await locked(run);
  }
});
test('a changed effect inside or outside the tile overrides a positive business receipt',async()=>{
  for(const fault of ['outside','inside']){
    const run=fixture();await train(run);
    const t=await run({fault});
    assert.deepEqual([t.result.status,t.result.reason],
      ['inspect',fault==='outside'?'variant-effect-invalid':'variant-effect-changed']);
    assert.deepEqual([t.teachers,t.attempts,t.inputs.length,t.checks],[0,1,1,1]);
    assert.equal(t.result.dispatched,true);
    assert.equal(t.stats.localCompleted,0);
    await locked(run);
  }
});
