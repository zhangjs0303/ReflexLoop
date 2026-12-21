'use strict';
// In-memory synthetic rasters only. There is no page, DOM, input or model.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createCueRouter}=require('../index.cjs');
const {createBranchWatch}=require('../../replay/branch-watch.cjs');
const {rgbPlane,encodePlane,fixture}=require('../sdk.cjs');
const {draw,click,pairs}=fixture();
const width=224,height=240,top=144,goal='Choose the first visible reference.';
const center=t=>({op:'click',x:t.x+Math.floor(t.width/2),y:t.y+Math.floor(t.height/2)});
function split(i,lit=-1){
  const {pixels}=rgbPlane(draw(i,lit)),cut=3*width*top;
  return {
    cue:encodePlane({width,height:top,pixels:pixels.subarray(0,cut)}).png,
    png:encodePlane({width,height,pixels:pixels.subarray(cut)}).png
  };
}
// Each glyph gets an exact synthetic name, available only to the fixture.
// Use asymmetric, odd-sized targets containing the learner's raw prediction.
// The approved target center differs from the center of the painted row.
function inventory(i){
  return ['A','Été: "甲"','B','丙','Delta'].map((name,row)=>({
    text:name+' '+i,x:8,y:48*row+2,width:191,height:41
  }));
}
function setup({pixels=false,direct=false,pauseLocal}={}){
  let t,version=0;
  const frame=()=>({version,png:Buffer.from(t.image)});
  const host={
    context:'synthetic-list',sessionKey:'test-only',guardedInput:true,reversibleSurface:true,
    capture(){t.last=frame();return t.last;},
    next(){t.image=t.png;t.choiceVersion=++version;return frame();},
    act(pin,action,{commit}){
      t.log.push('act');
      assert.equal(pin,t.last);
      assert.equal(pin.version,t.choiceVersion);
      commit();
      t.inputs.push({...action});
      t.image=split(t.i,Math.floor(action.y/48)).png;
      version++;
      return frame();
    }
  };
  function readTargets(view,options){
    t.log.push('read');
    t.reads.push({view,options});
    return t.options.inventory?t.options.inventory(t.rows,t.reads.length):t.rows;
  }
  const router=createCueRouter({host,direct,...(pixels?{}:{readTargets}),
    ...(pauseLocal===undefined?{}:{pauseLocal}),
    async decide(view){
      t.log.push('decide');t.calls.push(view);
      return t.options.reply??{op:'select',text:t.rows[t.row].text};
    },
    async checkOutcome(view){
      t.log.push('check');t.checks.push(view);
      return t.options.accept??true;
    }
  });
  return async(i,options={})=>{
    const {cue,png}=split(i);
    version++;
    t={i,options,cue,png,image:cue,row:pairs[i][0],rows:inventory(i),log:[],calls:[],reads:[],inputs:[],checks:[]};
    t.result=await router.run({scope:options.scope??'preview',goal,allowLocal:options.allowLocal??!direct,
      timeoutMs:12000,dispatchWithinMs:8000});
    t.counts=router.counts();
    return t;
  };
}
function noInput(t){
  assert.notEqual(t.result.status,'selected');
  assert(!t.log.includes('act'));
  assert.deepEqual(t.inputs,[]);
  assert.deepEqual(t.checks,[]);
}
function selected(t,route){
  const target=inventory(t.i)[t.row],action=center(target);
  assert.deepEqual([t.result.status,t.result.route],['selected',route],JSON.stringify(t.result));
  assert.equal(t.result.grounding.status,'matched');
  assert.deepEqual(t.log,route==='agent'?['decide','read','read','act','check']:['read','read','act','check']);
  if(route==='agent'){
    const {cue,png,...spec}=t.calls[0];
    assert.deepEqual(spec,{goal,width,height});
    assert.deepEqual(rgbPlane(cue),rgbPlane(t.cue));
    assert.deepEqual(rgbPlane(png),rgbPlane(t.png));
  }
  for(const {view,options} of t.reads){
    assert.deepEqual(view,{png:t.png,width,height,version:t.choiceVersion});
    assert(options.signal instanceof AbortSignal);
  }
  assert.deepEqual(t.inputs,[action]);
  const {signal,...check}=t.checks[0];
  assert(signal instanceof AbortSignal);
  assert.deepEqual(check,{cue:t.cue,before:t.png,after:split(t.i,t.row).png,goal,action,target});
}
async function trained(config){
  const run=setup(config);
  for(let i=0;i<5;i++)selected(await run(i),'agent');
  return run;
}

test('the teacher sees only the two rasters and goal; only the locator sees current control data',async()=>{
  const t=await setup({direct:true})(0);
  selected(t,'agent');
  assert.equal(t.counts.targetReads,2);
  assert.equal(t.checks[0].target.text,'Été: "甲" 0');
});

test('text mode rejects stop, coordinates and compound answers before reading targets',async()=>{
  for(const reply of [{op:'stop'},{op:'click',x:103,y:70},{op:'select',text:'A 0',x:1}]){
    const t=await setup()(0,{reply});
    noInput(t);assert.equal(t.reads.length,0);
  }
});

test('name matching cannot use case folding, substrings, normalization, trimming or nearest matches',async()=>{
  const text=inventory(0)[1].text;
  for(const value of [text.toLowerCase(),text.slice(1),text.normalize('NFD'),text+' ','absent']){
    const t=await setup()(0,{reply:{op:'select',text:value}});
    noInput(t);
  }
});

test('duplicate names, conflicting boxes and malformed or missing inventories never reach input',async()=>{
  for(const invalid of [
    ()=>undefined,()=>[],rows=>rows.slice(0,1),
    rows=>{rows[4].text=rows[1].text;return rows;},
    rows=>{rows[0].y=rows[1].y-1;return rows;},
    ...[{width:0},{height:-1},{x:0.5},{x:-1},{x:width},{y:height-1},{text:''}].map(
      patch=>rows=>{Object.assign(rows[4],patch);return rows;})
  ])noInput(await setup()(0,{inventory:invalid}));
});

test('the inventory size limit includes 2 and 128 and excludes 129 valid, distinct rectangles',async()=>{
  for(const size of [2,128,129]){
    const list=Array.from({length:size},(_,i)=>({text:'cell '+i,x:(i%16)*12,y:Math.floor(i/16)*22,width:10,height:20}));
    const t=await setup({direct:true})(0,{reply:{op:'select',text:'cell 1'},inventory:()=>list});
    if(size===129)noInput(t);
    else{
      assert.equal(t.result.status,'selected');
      assert.deepEqual(t.inputs,[center(list[1])]);
      assert.deepEqual(t.checks[0].target,list[1]);
    }
  }
});

test('dispatch rejects late changes to any label or rectangle even when the reader reuses an array',async()=>{
  for(const [i,patch] of [[1,{text:'changed'}],[4,{text:'other'}],[0,{width:190}],[1,{x:9}]]){
    const t=await setup()(0,{inventory(rows,n){
      if(n===2)Object.assign(rows[i],patch);
      return rows;
    }});
    assert.equal(t.reads.length,2);noInput(t);
  }
});

test('local and direct proposals land at the same approved center, not the raw learned point',async()=>{
  const run=await trained();
  const local=await run(5),agent=await setup({direct:true})(5);
  selected(local,'local');selected(agent,'agent');
  assert.equal(local.counts.targetReads,12);
  assert.deepEqual(local.inputs,agent.inputs);
  const raw=click(local.row);
  assert.notDeepEqual(local.inputs[0],{...raw,y:raw.y-top});
});

test('local operation cannot skip uniqueness, half-open containment or the second inventory check',async()=>{
  for(const fault of ['outside','duplicate','changed']){
    const run=await trained();
    const t=await run(5,{inventory(rows,n){
      const target=rows[pairs[5][0]];
      if(fault==='outside')target.width=click(pairs[5][0]).x-target.x;
      if(fault==='duplicate')rows[0].text=target.text;
      if(fault==='changed'&&n===2)target.text='changed';
      return rows;
    }});
    noInput(t);
    assert.equal(t.calls.length,0);
    assert(t.reads.length>=1);
    if(fault==='changed')assert.equal(t.reads.length,2);
  }
});

test('without a target reader ordinary pixel actions retain their original coordinates',async()=>{
  const reply={op:'click',x:19,y:53};
  const t=await setup({pixels:true})(0,{reply});
  assert.equal(t.result.status,'selected');
  assert.deepEqual(t.log,['decide','act','check']);
  assert.deepEqual(t.inputs,[reply]);
  assert(!Object.hasOwn(t.checks[0],'target'));
  noInput(await setup({pixels:true})(0));
});

test('a known fork pauses just this turn before local selection, with no branch hints to the agent',async()=>{
  const watch=createBranchWatch(),seen=[];
  const run=setup({pauseLocal(view){
    seen.push(view);
    return watch.peek()!==null;
  }});
  // Synthetic scene IDs arrive one at a time. 1,2 has led to both 3 and 4
  // by the time it returns. No later outcome is needed to pause on event 8.
  const ids=[1,2,3,1,2,4,1,2,5];
  for(const [i,id] of ids.entries()){
    watch.observe({index:i+1,id,from:i?ids[i-1]:null,atMs:400*i});
    const t=await run(i);
    selected(t,i<5||i===7?'agent':'local');
    assert.equal(t.result.pausedLocal,i===7);
    assert.equal(seen.length,i+1);
    assert.deepEqual(seen[i],{version:t.choiceVersion,png:t.png});
    assert.ok(Object.isFrozen(seen[i]));
    if(i===8){
      assert.equal(t.counts.decisions,6);
      assert.equal(t.counts.localCompleted,3);
      assert.equal(t.result.agentCompleted,5); // Paused decision did not train this worker.
    }
  }
});

test('paused turns across new scopes do not occupy memory or evict the learned route',async()=>{
  let pause=false;
  const run=await trained({pauseLocal:()=>pause});
  selected(await run(5),'local');
  pause=true;
  for(let i=0;i<5;i++){
    const turn=await run(i,{scope:'fresh-'+i});
    selected(turn,'agent');
    assert.deepEqual([turn.counts.contexts,turn.counts.evictions],[1,0]);
  }
  pause=false;
  selected(await run(6),'local');
});

test('an unpaused hook cannot grant local input and a direct control bypasses the hook',async()=>{
  let calls=0;
  const pauseLocal=()=>{calls++;return false;};
  const run=await trained({pauseLocal});
  selected(await run(5,{allowLocal:false}),'agent');
  assert.equal(calls,6);
  const direct=await setup({direct:true,pauseLocal})(0);
  selected(direct,'agent');
  assert.equal(direct.result.pausedLocal,false);
  assert.equal(calls,6);
});

test('invalid pause checks hand off before any decision or input and keep the router blocked',async()=>{
  let assimilated=false;
  for(const pauseLocal of [
    ()=>undefined,()=>0,()=>({then(){assimilated=true;}}),
    ()=>Promise.resolve(false),async()=>{throw Error('async');},
    ({png})=>{png[0]^=1;return false;},()=>{throw Error('failed check');}
  ]){
    const run=setup({pauseLocal}),t=await run(0);
    noInput(t);
    assert.deepEqual(t.log,[]);
    assert.deepEqual([t.result.status,t.counts.blocked],['handoff',true]);
    const next=await run(1);
    noInput(next);
    assert.equal(next.result.reason,'needs-reset');
  }
  assert.equal(assimilated,false);
});

test('the paused agent may decline, without local fallback on this or the next turn',async()=>{
  let pause=false;
  const run=await trained({pauseLocal:()=>pause});
  pause=true;
  const stopped=await run(5,{reply:{op:'stop'}});
  noInput(stopped);
  assert.deepEqual(stopped.log,['decide']);
  assert.equal(stopped.result.pausedLocal,true);
  pause=false;
  const next=await run(6);
  noInput(next);
  assert.equal(next.result.reason,'needs-reset');
});
