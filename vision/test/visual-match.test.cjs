'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {image}=require('./raster.cjs');
const {createAgentLoop}=require('../agent-loop.cjs');
const {openStoredAgent,clearStoredAgent}=require('../agent-store.cjs');
const {attachPixelAgent}=require('../agent-driver.cjs');
const {connectVision}=require('../example-harness.cjs');

// Only the test controller has indices and coordinates. Nothing here is
// available to the agent loop apart from the resulting full-size PNGs.
const scope='private-visual-selection',width=224,top=144,stride=48,height=top+5*stride;
const pairs=[[1,4],[1,3],[3,2],[0,2],[4,1],[2,0],[3,1],[4,2],[0,3],[1,2]];
const click=row=>({op:'click',x:width/2,y:top+(row+0.5)*stride});
const cache=new Map();
// Six independent bits mapped to 32 interior cells. Each pair of distinct
// emblems differs in at least half those cells. No text or platform fonts.
function ink(id,x,y){
  if(x<0||x>=30||y<0||y>=18)return false;
  const col=Math.floor(x/3),row=Math.floor(y/3);
  if(!col||col===9||!row||row===5)return (col+row)%2===0;
  let n=id&(32+(row-1)*8+col-1),odd=0;
  for(;n;n>>=1)odd^=n&1;
  return odd===1;
}
function draw(i,lit=-1,variation=''){
  const key=[i,lit,variation].join('/');
  if(!cache.has(key)){
    // Avoid the one pattern with constant fill in every interior cell.
    const [a,b]=pairs[i],names=Array.from({length:5},(_,j)=>{
      const id=1+5*i+j;
      return id<32?id:id+1;
    });
    if(variation==='duplicate')names[(a+1)%5]=names[a];
    const values=[variation==='missing'?62:names[a],names[b]];
    cache.set(key,image(width,height,(x,y)=>{
      if(variation==='extra'&&x===width-3&&y===2)return [0,0,0];
      if(y<top){
        if(x>=16&&x<(variation==='heading'?104:124)&&y>=16&&y<28)return [20,20,20];
        for(let k=0;k<2;k++){
          const v=y-(54+48*k);
          if(v>=0&&v<18&&x>=16&&x<68+12*k)return [45,45,45];
          if(ink(values[k],x-128,v))return [k===0&&variation==='repaint'?1:0,0,0];
        }
        return [255,255,255];
      }
      const row=Math.floor((y-top)/stride),mark=ink(names[row],x-20,y-click(row).y+9);
      if(row===lit&&variation==='overlay'&&x>=130&&x<190&&Math.abs(y-click(row).y+0.5)<10)
        return [209,27,27];
      if(row===lit)return mark?[255,255,255]:[22,70,157];
      return mark?[0,0,0]:row%2?[242,242,242]:[255,255,255];
    }));
  }
  return Buffer.from(cache.get(key));
}
// The Python IPC tests use the identical synthetic images.
if(require.main!==module){
  module.exports={draw,click,pairs};
  return;
}
function fixture(loop=createAgentLoop({visualMatch:true}),start=0){
  let serial=start;
  return async function step(i,expected='agent',opts={}){
    const {version=++serial,variation='',row=pairs[i][0],effect=row,grant=true,
      status=expected==='none'?'handoff':'selected',area=scope}=opts;
    const before=draw(i,-1,variation),after=draw(i,effect,variation),action=click(row),calls=[];
    const result=await loop.run({scope:area,version,before,
      perform(...args){calls.push(['agent',...args]);return {action,after,verified:true};},
      tryLocal:grant?(...args)=>{calls.push(['local',...args]);return {after,verified:true};}:undefined});
    const msg=JSON.stringify([i,variation,expected,result]);
    assert.deepEqual([result.route,result.status],[expected,status],msg);
    assert.deepEqual(calls,expected==='local'?[['local',{version,before,action}]]:
      expected==='none'?[]:[['agent']],msg);
    assert.equal(result.visualMatch,true);
    assert.doesNotMatch(JSON.stringify(result),/private-|iVBOR|"(?:scope|png|before|after|action|policyId|x|y)"\s*:/);
    return result;
  };
}
async function practice(step){
  for(let i=0;i<5;i++)await step(i);
}

test('unseen glyphs link the first field to an unpracticed row from the current PNG alone',async()=>{
  const loop=createAgentLoop({visualMatch:true}),step=fixture(loop);
  await practice(step);
  const report=await step(5,'local');
  assert.deepEqual([report.eligible,report.shadowAccepted,report.reason],[true,false,'promoted']);
  assert.deepEqual([report.agentCompleted,report.localCompleted],[5,1]);
  const follow=await step(6,'local');
  assert.equal(follow.examples,report.examples);
});

test('the reference can be learned from either field with identical visible screens',async()=>{
  const step=fixture();
  for(let i=0;i<5;i++)await step(i,'agent',{row:pairs[i][1],grant:false});
  const hit=await step(5,'local',{row:pairs[5][1]});
  assert.equal(hit.eligible,true);
});

test('only opt-in pixel matching handles these views, incompatible modes are rejected',()=>{
  const enabled={visualMatch:true};
  assert.equal(Object.hasOwn(createAgentLoop().stats(),'visualMatch'),false);
  assert.equal(Object.hasOwn(createAgentLoop({visualMatch:false}).stats(),'visualMatch'),false);
  assert.equal(createAgentLoop(enabled).stats().visualMatch,true);
  for(const visualMatch of [0,1,'true',{},null,[]])assert.throws(()=>createAgentLoop({visualMatch}));
  for(const other of [{auto:true},{sceneLimit:2},{reorder:true},{factorLimit:11}])
    assert.throws(()=>createAgentLoop({...enabled,...other}));
  const host={reversibleSurface:true,context:scope,capture:assert.fail,act:assert.fail};
  const conflict={host,...enabled,bindings:true};
  assert.throws(()=>attachPixelAgent({...conflict,perform:assert.fail}));
  assert.throws(()=>connectVision({...conflict,goal:'preview',vision:{decide:assert.fail,verify:assert.fail}}));
});

test('repeating a verified observation does not replace a new shadow check',async()=>{
  const step=fixture();
  for(let i=0;i<3;i++)await step(i);
  const first=await step(3);
  assert.deepEqual([first.shadowAccepted,first.checks,first.eligible],[true,1,false]);
  for(let k=0;k<2;k++){
    const duplicate=await step(3);
    assert.deepEqual([duplicate.shadowAccepted,duplicate.checks,duplicate.examples],
      [false,1,first.examples]);
  }
  assert.equal((await step(4)).shadowAccepted,true);
  await step(5,'local');
});

test('rerendering the same reference with one channel changed by one is not fresh evidence',async()=>{
  const step=fixture();
  for(let i=0;i<4;i++)await step(i);
  assert.ok(!draw(3).equals(draw(3,-1,'repaint')));
  const duplicate=await step(3,'agent',{variation:'repaint'});
  assert.equal(duplicate.shadowAccepted,false);
  assert.equal(duplicate.checks,1);
  assert.equal((await step(4)).shadowAccepted,true);
  await step(5,'local');
});

test('changed instruction, unexpected ink, missing reference or duplicate match block a local grant',async()=>{
  for(const variation of ['heading','extra','duplicate','missing']){
    const step=fixture();
    await practice(step);
    const miss=await step(5,'agent',{variation});
    assert.equal(miss.eligible,false,variation);
    assert.equal(miss.shadowAccepted,false,variation);
  }
});

test('a different independently verified choice on audit revokes the old rule',async()=>{
  const step=fixture(createAgentLoop({visualMatch:true,auditEvery:2}));
  await practice(step);
  await step(5,'local');
  const audit=await step(6,'agent',{row:pairs[6][1]});
  assert.deepEqual([audit.audit,audit.agreed,audit.counterexample,audit.readyHabits],[true,false,true,0]);
  assert.equal((await step(7)).eligible,false);
});

test('highlighting another row despite affirmative feedback stops without a retry',async()=>{
  const step=fixture();
  await practice(step);
  const fail=await step(5,'local',{effect:pairs[5][1],status:'inspect'});
  assert.deepEqual([fail.reason,fail.locked],['unexpected-effect',true]);
  assert.equal((await step(6,'none')).reason,'needs-reset');
});

test('an extra overlay in a correctly highlighted row invalidates the effect',async()=>{
  const step=fixture();
  await practice(step);
  assert.ok(draw(5).equals(draw(5,-1,'overlay')));
  assert.ok(!draw(5,2).equals(draw(5,2,'overlay')));
  const fail=await step(5,'local',{variation:'overlay',status:'inspect'});
  assert.deepEqual([fail.reason,fail.locked],['unexpected-effect',true]);
  assert.equal((await step(6,'none')).reason,'needs-reset');
});

test('the PNG bridge uses the original one-step callback without supplying metadata or predictions',async()=>{
  let current,next,expected,presses=0;
  const goal='Reversible icon preview';
  const host={context:scope,reversibleSurface:true,
    capture(){return current;},
    act(pinned,action){
      assert.equal(pinned,current);
      assert.deepEqual(action,expected);
      presses++;
      return current=next;
    }
  };
  const driver=connectVision({host,goal,visualMatch:true,
    vision:{
      decide(input){assert.deepEqual(input,{goal,png:current.png,width,height});return expected;},
      verify(input){assert.deepEqual(input,{goal,after:next.png});return true;}
    },
    verifyLocal({action,after}){
      assert.deepEqual(action,expected);
      return after.equals(next.png);
    }});
  for(let i=0;i<7;i++){
    current={png:draw(i),version:2*i+1};
    next={png:draw(i,pairs[i][0]),version:2*i+2};
    expected=click(pairs[i][0]);
    const turn=await driver.run({scope,allowLocal:i!==5});
    assert.deepEqual([turn.status,turn.route,turn.attempted],['selected',i===6?'local':'agent',true]);
    if(i===5)assert.equal(turn.reason,'observe');
  }
  assert.deepEqual(driver.counts(),{decisions:6,reviews:6,localChecks:1});
  assert.equal(presses,7);
});

test('retention pins the pixel mode and restores evidence separately from each action grant',
  {skip:!['linux','darwin'].includes(process.platform)},async()=>{
  const memoryDir=fs.mkdtempSync(path.join(os.tmpdir(),'reflexloop-match-'));
  const options={scope,memoryDir,retainScreens:true,policyId:'preview',visualMatch:true};
  try{
    await assert.rejects(openStoredAgent({...options,retainScreens:false}));
    const first=await openStoredAgent(options);
    try{await practice(fixture(first));}finally{first.close();}
    await assert.rejects(openStoredAgent({...options,visualMatch:false}),/policy-mismatch/);
    const second=await openStoredAgent(options);
    try{
      assert.deepEqual(second.resume,{turns:5,restored:true,versionFloor:5,locked:false,
        visualState:{readyHabits:1,checks:2,examples:5}});
      const step=fixture(second,5);
      assert.equal((await step(5,'none',{version:5})).reason,'stale-version');
      await step(5,'local');
    }finally{second.close();}
    const third=await openStoredAgent(options);
    try{
      assert.equal(third.resume.versionFloor,6);
      assert.deepEqual(third.resume.visualState,{readyHabits:1,checks:2,examples:5});
      const step=fixture(third,6);
      const passive=await step(6,'agent',{grant:false});
      assert.deepEqual([passive.reason,passive.eligible],['observe',true]);
    }finally{third.close();}
    clearStoredAgent(memoryDir);
  }finally{fs.rmSync(memoryDir,{recursive:true,force:true});}
});
