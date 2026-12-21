'use strict';
// Deterministic contract tests. No app, network, timers or external model.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {rgbPlane,encodePlane,fixture}=require('../sdk.cjs');
const {draw,click,pairs}=fixture();
const {createCueRouter}=require('../index.cjs');
const top=144,width=224,height=240;
const goalA='Use the first visible reference.',goalB='Use the second visible reference.';
const point=row=>({...click(row),y:click(row).y-top});

function split(i,lit=-1,swap=false){
  const {pixels}=rgbPlane(draw(i,lit));
  const stride=3*width,cut=top*stride;
  if(swap){
    // Swap ONLY the two reference glyphs on the earlier screen. Headings,
    // row order and all pixels of the currently actionable list stay fixed.
    for(let y=54;y<72;y++){
      const a=y*stride+128*3,b=a+48*stride;
      const temp=Buffer.from(pixels.subarray(a,a+90));
      pixels.copy(pixels,a,b,b+90);temp.copy(pixels,b);
    }
  }
  return {
    cue:encodePlane({width,height:top,pixels:pixels.subarray(0,cut)}).png,
    png:encodePlane({width,height,pixels:pixels.subarray(cut)}).png
  };
}

// A synthetic host with a monotonically versioned cue, options and observed
// effect. Only this controller knows which fixture to draw. Neither next()
// nor capture() can convey a row number, an action or a correctness hint.
function setup(config={}){
  let serial=0,t;
  const frame=()=>({version:t.version,png:Buffer.from(t.image)});
  const change=phase=>{
    if(t.options.cancel===phase)t.abort.abort();
    if(t.options.rotate===phase)host.sessionKey+='-rotated';
  };
  const host={
    context:'synthetic-two-views',sessionKey:'isolated',reversibleSurface:true,guardedInput:true,
    async capture({signal}){
      signal.throwIfAborted();
      t.log.push('capture-'+t.phase);
      if(t.phase==='choice'||t.phase==='after'){
        const fault=t.options[t.phase+'Change'];
        if(fault==='pixels')t.image=split(9).png;
        if(fault==='version')t.version=++serial;
      }
      t.last=frame();
      return t.last;
    },
    async next(pin,{signal}){
      t.log.push('next');
      assert.equal(t.phase,'cue');
      assert.equal(pin,t.last);
      signal.throwIfAborted();
      t.phase='choice';t.image=t.png;
      if(!t.options.sameChoiceVersion)t.version=++serial;
      if(t.options.skipChoiceVersion)t.version=++serial;
      change('next');
      return frame();
    },
    async act(pin,action,{signal,commit}){
      t.log.push('act');
      t.pinOK=pin===t.last&&t.phase==='choice'&&pin.version===t.version&&pin.png.equals(t.image);
      if(!t.pinOK)throw Error('stale-host-input');
      signal.throwIfAborted();
      change('commit');
      if(!t.options.skipCommit){
        commit();
        t.inputs.push({...action});
      }
      t.phase='after';
      const row=Math.floor(action.y/48);
      t.image=t.options.unchanged?t.png:split(t.i,t.options.wrongEffect?(row+1)%5:row).png;
      if(!t.options.sameAfterVersion)t.version=++serial;
      return frame();
    }
  };
  const router=createCueRouter({host,...config,
    async decide(view,{signal}){
      t.log.push('decide');t.calls.push(view);
      signal.throwIfAborted();
      change('decide');
      return t.options.reply??point(t.target);
    },
    async checkOutcome(view){
      t.log.push('check');t.checks.push(view);
      change('check');
      return t.options.accept??true;
    }
  });
  async function turn(i,options={}){
    const goal=options.goal??goalA;
    const target=pairs[i][Number(goal===goalB)^Number(!!options.swap)];
    const {cue,png}=split(i,-1,options.swap);
    const version=options.version??++serial;
    t={options,goal,i,target,cue,png,version,image:cue,phase:'cue',log:[],calls:[],checks:[],inputs:[],
      abort:new AbortController()};
    t.result=await router.run({scope:options.scope??'demo',goal,allowLocal:options.allowLocal??!config.direct,
      timeoutMs:12000,dispatchWithinMs:8000,signal:t.abort.signal});
    return t;
  }
  return turn;
}
function selected(t,route){
  const {result:r,log,calls,checks,inputs,target,goal,cue,png}=t;
  assert.deepEqual([r.status,r.route],['selected',route],JSON.stringify({r,log}));
  assert.deepEqual(inputs,[point(target)]);
  assert.equal(t.pinOK,true);
  assert.equal(calls.length,route==='agent'?1:0);
  if(calls.length){
    const {cue:seenCue,png:seenList,...spec}=calls[0];
    assert.deepEqual(spec,{width,height,goal});
    assert.deepEqual(rgbPlane(seenCue),rgbPlane(cue));
    assert.deepEqual(rgbPlane(seenList),rgbPlane(png));
    assert(log.indexOf('decide')>log.indexOf('next'));
    assert(log.lastIndexOf('capture-choice')>log.indexOf('decide'));
  }
  assert(log.lastIndexOf('capture-choice')>log.indexOf('next'));
  assert(log.lastIndexOf('capture-choice')<log.indexOf('act'));
  assert(log.lastIndexOf('capture-after')>log.indexOf('act'));
  assert.equal(checks.length,1);
  const {signal,...view}=checks[0];
  assert(signal instanceof AbortSignal);
  assert.deepEqual(view,{cue,before:png,after:split(t.i,target).png,action:point(target),goal});
}
function stopped(t){
  assert.notEqual(t.result.status,'selected',JSON.stringify(t.log));
  assert.deepEqual(t.inputs,[]);
  assert.equal(t.checks.length,0);
}
async function trained(config={}){
  const turn=setup(config);
  for(let i=0;i<5;i++)selected(await turn(i),'agent');
  return turn;
}

test('identical choice PNGs lead to different local points when the preceding cue changes',async()=>{
  const turn=await trained();
  const a=await turn(5),b=await turn(5,{swap:true});
  assert(a.png.equals(b.png)&&!a.cue.equals(b.cue));
  selected(a,'local');selected(b,'local');
  assert.notDeepEqual(a.inputs,b.inputs);
});

test('two fresh shadow matches are necessary; replaying the same cue with a new version earns no credit',async()=>{
  const turn=setup();
  for(let i=0;i<3;i++)selected(await turn(i),'agent');
  for(const [i,accepted] of [[3,true],[3,false],[4,true]]){
    const t=await turn(i);
    selected(t,'agent');assert.equal(t.result.shadowAccepted,accepted);
  }
  selected(await turn(5),'local');
});

test('a new goal or scope cannot borrow a learned point, even for identical images',async()=>{
  for(const change of [{goal:goalB},{scope:'other-scope'}]){
    const turn=await trained();
    const local=await turn(5);
    selected(local,'local');
    const fresh=await turn(5,change);
    assert(fresh.cue.equals(local.cue)&&fresh.png.equals(local.png));
    selected(fresh,'agent');
    if(change.goal)assert.notDeepEqual(fresh.inputs,local.inputs);
  }
});

test('direct control always uses the supplied decision and an explicit audit returns to the agent',async()=>{
  const direct=setup({direct:true});
  for(let i=0;i<7;i++)selected(await direct(i),'agent');
  const turn=await trained({auditEvery:2});
  selected(await turn(5),'local');selected(await turn(6),'agent');
});

test('a stop, a point on the earlier screen or any out-of-bounds coordinate never reaches act',async()=>{
  for(const reply of [{op:'stop'},{...point(0),y:-top+54},{...point(0),y:height},
    {...point(0),x:width},{...point(0),x:0.5},click(4)]){
    const t=await setup()(0,{reply});
    stopped(t);assert(!t.log.includes('act'));
  }
});

test('versions must advance through the cue, choice and result and cannot be replayed',async()=>{
  const turn=setup();
  selected(await turn(0),'agent');
  const replay=await turn(1,{version:1,goal:goalB});
  stopped(replay);assert.equal(replay.calls.length,0);
  for(const gap of [{sameChoiceVersion:true},{skipChoiceVersion:true}]){
    const stale=await setup()(0,gap);
    stopped(stale);assert.equal(stale.calls.length,0);
  }
  const stale=await setup()(0,{sameAfterVersion:true});
  assert.notEqual(stale.result.status,'selected');
  assert.equal(stale.inputs.length,1);
});

test('either route rechecks the live choice after prediction and rejects changed pixels or version',async()=>{
  for(const change of ['pixels','version'])for(const local of [false,true]){
    const turn=local?await trained():setup();
    const t=await turn(5,{choiceChange:change});
    stopped(t);assert(!t.log.includes('act'));
  }
});

test('abort or loss of authority mid-turn prevents dispatch, including at the last commit gate',async()=>{
  for(const options of [{cancel:'next'},{cancel:'decide'},{cancel:'commit'},
    {rotate:'next'},{rotate:'decide'},{rotate:'commit'}]){
    const t=await setup()(0,options);
    stopped(t);
    assert(t.log.includes(options.cancel==='commit'||options.rotate==='commit'?'act':options.cancel??options.rotate));
  }
});

test('a fabricated result without a commit cannot count, even with a plausible changed image',async()=>{
  const t=await setup()(0,{skipCommit:true});
  assert(t.log.includes('act'));stopped(t);
});

test('changed readback, an unchanged image or a non-true receipt never earns success or a retry',async()=>{
  for(const options of [{afterChange:'pixels'},{afterChange:'version'},{unchanged:true},{accept:false},{accept:'true'}]){
    const t=await setup()(0,options);
    assert.notEqual(t.result.status,'selected',JSON.stringify(options));
    assert.deepEqual(t.inputs,[point(t.target)]);
    assert.equal(t.calls.length,1);
    assert(t.checks.length<=1);
  }
});

test('a wrong highlight on a local action overrides a positive receipt without retrying the model',async()=>{
  const turn=await trained();
  const t=await turn(5,{wrongEffect:true});
  assert.notEqual(t.result.status,'selected');
  assert.deepEqual(t.inputs,[point(t.target)]);
  assert.equal(t.calls.length,0);
});

test('changing just the past cue after exactly the same verified history changes the local action',async()=>{
  const first=await trained(),second=await trained();
  const a=await first(5),b=await second(5,{swap:true});
  assert.equal(a.version,b.version);
  assert.equal(a.goal,b.goal);
  assert.deepEqual(a.png,b.png);
  assert.notDeepEqual(a.cue,b.cue);
  selected(a,'local');selected(b,'local');
  assert.notDeepEqual(a.inputs,b.inputs);
  assert.equal(a.calls.length+b.calls.length,0);
});

test('a goal interruption requires a new decision, then restores only the earlier goal',async()=>{
  const step=await trained();
  selected(await step(5),'local');
  selected(await step(6,{goal:goalB}),'agent');
  selected(await step(7),'local');
  selected(await step(8,{goal:goalB}),'agent');
});
