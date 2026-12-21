'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {performance}=require('node:perf_hooks');
const {setImmediate:nextTurn}=require('node:timers/promises');
const {createTargetRouter}=require('../example-harness.cjs');
const {draw,click,pairs}=require('./visual-match.test.cjs');

// A test-only reader supplies literal names for the five visible glyphs.
// Only the controller knows which row the top or bottom reference means.
const scope='private-scope',upper='private-top',lower='private-bottom';
const names=["O'Neil","O’Neil",'王·安（甲）','A.B - 陈','Müller, No. 2'];
function targets(){
  return names.map((text,i)=>({text,x:2,y:145+48*i,width:221,height:47}));
}
function fixture(options={}){
  const clicks=[],decisions=[],reads=[],checks=[],hooks={};
  let serial=0,view,frame;
  function show(i,goal=upper,allowLocal=false){
    const row=pairs[i][goal===upper?0:1];
    frame={version:++serial,png:draw(i)};
    view={i,goal,row,target:targets()[row],before:Buffer.from(frame.png),version:serial};
    return {goal,notice:{version:serial,id:'private-notice-'+serial,allowLocal}};
  }
  const host={
    context:'private-app',sessionKey:'private-window',reversibleSurface:true,guardedInput:true,
    capture(){return frame;},
    act(pin,action,{signal,commit}){
      signal.throwIfAborted();
      if(commit)assert.equal(commit(),true);
      clicks.push({...action});
      assert.equal(pin,frame);
      const row=Math.floor((action.y-144)/48);
      return frame={version:++serial,png:draw(view.i,row)};
    }
  };
  function decide(...args){
    const [value,{signal}]=args;
    decisions.push(args);
    if(hooks.decide)return hooks.decide(value,signal,frame);
    return {op:'select',text:view.target.text};
  }
  function readTargets(...args){
    const [value,{signal}]=args;
    reads.push(args);
    return hooks.read?hooks.read(targets(),signal,frame):targets();
  }
  function checkOutcome(...args){
    checks.push(args);
    const [record]=args;
    if(hooks.check)return hooks.check(record);
    return record.goal===view.goal&&record.before.equals(view.before)&&
      record.after.equals(draw(view.i,view.row))&&record.target.text===view.target.text;
  }
  const config={host,decide,readTargets,checkOutcome,measure:true,direct:false,...options};
  const router=createTargetRouter(config);
  const run=(extra={})=>router.run({scope,goal:view.goal,...extra});
  async function warm(){
    for(let i=0;i<5;i++){
      show(i);
      const t=await run();
      assert.deepEqual([t.status,t.route],['selected','agent']);
    }
    clicks.length=decisions.length=reads.length=checks.length=0;
  }
  return {router,config,host,show,run,warm,clicks,decisions,reads,checks,hooks};
}
function stopped(t,f){
  assert.ok(['inspect','handoff','stopped'].includes(t.status),JSON.stringify(t));
  assert.deepEqual([f.clicks.length,f.checks.length],[0,0]);
}
function isolated(args,expected){
  assert.equal(args.length,2);
  assert.deepEqual(Reflect.ownKeys(args[0]).sort(),Object.keys(expected).sort());
  assert.deepEqual(args[0],expected);
  assert.deepEqual(Reflect.ownKeys(args[1]),['signal']);
  assert.ok(args[1].signal instanceof AbortSignal);
}

test('only the teacher receives the goal, only the reader receives the revision',async()=>{
  const f=fixture();
  f.show(0);
  const turn=await f.run();
  assert.deepEqual([turn.status,turn.route],['selected','agent']);
  const view={png:draw(0),width:224,height:384};
  assert.equal(f.decisions.length,1);
  isolated(f.decisions[0],{...view,goal:upper});
  assert.equal(f.reads.length,1);
  for(const args of f.reads)isolated(args,{...view,version:1});
  assert.deepEqual(f.clicks,[click(1)]);
  assert.equal(f.checks.length,1);
  const [{signal,...checked}]=f.checks[0];
  assert.ok(signal instanceof AbortSignal);
  assert.deepEqual(checked,{before:draw(0),after:draw(0,1),goal:upper,
    target:targets()[1],action:click(1)});
  assert.doesNotMatch(JSON.stringify(turn),/private-|iVBOR|Neil/);
});

test('exact punctuation, Unicode and odd rectangle sizes survive shuffled target lists',async()=>{
  const f=fixture({direct:true});
  f.hooks.read=list=>list.reverse();
  for(const i of [0,2,3,4,5]){
    f.show(i);
    const result=await f.run();
    const j=pairs[i][0];
    assert.deepEqual([result.status,result.route],['selected','agent']);
    assert.deepEqual(f.clicks.at(-1),click(j));
    assert.deepEqual(f.checks.at(-1)[0].target,targets()[j]);
  }
  assert.equal(f.decisions.length,5);
});

test('a model cannot submit coordinates, a partial match or a second command',async()=>{
  for(const value of [click(1),{op:'select',text:names[1],x:112,y:216},
    {op:'select',text:'Neil'},{op:'select',text:'o’neil'},{op:'select',text:'O’Neil '},
    {op:'select',text:'O’Neil\n'},{op:'select',text:''},{op:'select',text:1},
    {op:'select',text:names[1],then:'submit'},null,{op:'stop'}]){
    const f=fixture();
    f.hooks.decide=()=>value;
    f.show(0);
    stopped(await f.run(),f);
    assert.equal(f.decisions.length,1);
  }
});

test('unavailable, overlapping or ambiguous target maps never dispatch a click',async()=>{
  for(const read of [
    ()=>[],()=>null,()=>{throw Error('reader unavailable');},
    list=>list.filter(t=>t.text!==names[1]),
    list=>{list[2].text=names[1];return list;},
    list=>{list[2].y=list[1].y+list[1].height-1;return list;},
    list=>{list[4].y=list[3].y;return list;},
    ...[{x:-1},{width:0},{height:0},{x:1.5},{width:223},{y:350}].map(fields=>
      list=>{Object.assign(list[1],fields);return list;})
  ]){
    const f=fixture();
    f.hooks.read=read;
    f.show(0);
    stopped(await f.run(),f);
    assert.ok(f.reads.length>0);
  }
});

test('an unrelated malformed label or compatibility collision invalidates the whole map',async()=>{
  for(const change of [
    rows=>{rows[4].text='Ａ.B - 陈';},
    rows=>{rows[4].text='unused';rows[3].text='unused';},
    rows=>{rows[3].hint='prefer this item';},
    rows=>{rows[3].width=1;},rows=>{rows[0].height=1;},
    ...['',' before','after ','a\tb','x'.repeat(257)].map(text=>rows=>{rows[4].text=text;})
  ]){
    const f=fixture();
    f.hooks.read=rows=>{change(rows);return rows;};
    f.show(0);
    stopped(await f.run(),f);
  }
});

test('the authorized rectangle count is capped even when all labels and regions are distinct',async()=>{
  for(const count of [128,129]){
    const f=fixture();
    f.hooks.read=rows=>rows.concat(Array.from({length:count-rows.length},(_,i)=>
      ({text:'badge-'+i,x:i%80*2,y:Math.floor(i/80)*2,width:2,height:2})));
    f.show(0);
    const turn=await f.run();
    if(count===129)stopped(turn,f);
    else assert.equal(turn.status,'selected');
  }
});

test('permissions, session and pinned bytes are still checked after reading targets',async()=>{
  for(const mutate of [
    (host)=>{host.reversibleSurface=false;},
    (host)=>{host.sessionKey='different-window';},
    (_,frame)=>{frame.version++;},
    (_,frame)=>{frame.png=draw(0,-1,'extra');}
  ]){
    const f=fixture();
    f.hooks.read=(items,signal,frame)=>{mutate(f.host,frame);return items;};
    f.show(0);
    stopped(await f.run(),f);
    assert.ok(f.reads.length>0);
  }
});

test('a new picture can use a learned row only with a current grant and fresh target check',async()=>{
  const f=fixture();
  await f.warm();
  f.show(5);
  const t=await f.run({allowLocal:true});
  assert.deepEqual([t.status,t.route],['selected','local']);
  assert.equal(f.decisions.length,0);
  assert.ok(f.reads.length>0);
  for(const args of f.reads)isolated(args,{png:draw(5),width:224,height:384,version:11});
  assert.deepEqual(f.clicks,[click(pairs[5][0])]);
  assert.deepEqual(f.checks[0][0].target,targets()[pairs[5][0]]);
  f.show(6);
  const other=await f.run();
  assert.deepEqual([other.status,other.route,f.decisions.length],['selected','agent',1]);
});

test('local replay cannot click a formerly valid point outside the new target map',async()=>{
  for(const variant of ['missing','ambiguous','right-edge']){
    const f=fixture();
    await f.warm();
    f.show(5);
    const row=pairs[5][0];
    f.hooks.read=items=>{
      if(variant==='missing')items.splice(row,1);
      if(variant==='ambiguous')items[0].text=items[row].text;
      if(variant==='right-edge')items[row].width=click(row).x-items[row].x;
      return items;
    };
    stopped(await f.run({allowLocal:true}),f);
    assert.ok(f.reads.length>0);
  }
});

test('neither teacher nor replay can claim a selection without independent acceptance',async()=>{
  for(const local of [false,true])for(const verdict of [()=>false,()=>1,()=>{throw Error('failed');}]){
    const f=fixture();
    if(local)await f.warm();
    f.show(5);
    f.hooks.check=verdict;
    const t=await f.run({allowLocal:local});
    assert.deepEqual([t.status,t.route,f.clicks.length,f.checks.length],
      ['inspect',local?'local':'agent',1,1]);
    f.show(6);
    const blocked=await f.run();
    assert.deepEqual([blocked.reason,f.clicks.length],['needs-reset',1]);
  }
});

test('one bounded stream preserves two independent goal bindings on identical images',async()=>{
  const f=fixture();
  let n=0;
  const stream=await f.router.follow({scope,maxSteps:16,timeoutMs:20000,
    next(){
      if(n===12)return null;
      const i=n>>1,goal=n++%2?lower:upper;
      return f.show(i,goal,i===5);
    }});
  assert.deepEqual([stream.status,stream.selected,stream.localCompleted],['done',12,2]);
  assert.equal(f.decisions.length,10);
  assert.equal(f.checks.length,12);
  assert.deepEqual(f.clicks,pairs.slice(0,6).flatMap(rows=>rows.map(click)));
  assert.doesNotMatch(JSON.stringify(stream),/private-|iVBOR|Neil/);
});

test('cancelled target discovery cannot dispatch when its promise later resolves',async()=>{
  const f=fixture(),controller=new AbortController();
  let release;
  const wait=new Promise(resolve=>{release=resolve;});
  f.hooks.read=async list=>{controller.abort();await wait;return list;};
  f.show(0);
  const turn=await f.run({signal:controller.signal});
  release();
  await nextTurn();
  stopped(turn,f);
  assert.equal(turn.reason,'aborted');
});

test('time spent resolving a target counts against the input deadline',async t=>{
  let now=1000;
  t.mock.method(performance,'now',()=>now);
  const f=fixture();
  f.show(0);
  f.hooks.read=list=>{now+=100;return list;};
  const turn=await f.run({dispatchWithinMs:100,timeoutMs:10000});
  stopped(turn,f);
  assert.equal(turn.reason,'dispatch-expired');
  // The original I/O promise must finish unwinding before the lock is released.
  await nextTurn();
  f.router.forget();
  f.show(1);
  f.hooks.read=undefined;
  const timely=await f.run({dispatchWithinMs:100,timeoutMs:10000});
  assert.deepEqual([timely.status,timely.dispatch.expired],['selected',false]);
});

test('single shadow is opt-in only on verified previews, and never admits other drivers',()=>{
  const f=fixture();
  for(const listShadowMatches of [0,3,null,false,'1'])
    assert.throws(()=>createTargetRouter({...f.config,listShadowMatches}));
  for(const extra of [{direct:true},{checkOutcome:undefined},{verifyLocal:()=>true},
    {shadowMatches:1},{host:{...f.host,reversibleSurface:false}}])
    assert.throws(()=>createTargetRouter({...f.config,listShadowMatches:1,...extra}));
  const {createVisionRouter}=require('../example-harness.cjs');
  const legacy={host:f.host,review:'agent',vision:{decide:f.config.decide,verify:()=>true}};
  assert.throws(()=>createVisionRouter({...legacy,shadowMatches:1}));
  assert.throws(()=>createVisionRouter({...legacy,listShadowMatches:1}));
  assert.throws(()=>require('../agent-loop.cjs').createAgentLoop({adaptive:true,shadowMatches:1}));
});

test('a promoted list still needs two varying positions and a fresh shadow before every early grant',async()=>{
  for(const n of [1,2]){
    const f=fixture({listShadowMatches:n});
    let accepted=0,firstLocal;
    for(let i=0;i<6;i++){
      f.show(i);
      const turn=await f.run({allowLocal:true});
      assert.equal(turn.status,'selected');
      if(turn.route==='local'){
        assert(accepted>=n);
        firstLocal??=i;
      }
      if(turn.shadowAccepted)accepted++;
    }
    assert.equal(firstLocal,n===1?4:5);
    assert.equal(f.checks.length,6);
    assert.deepEqual(f.router.counts(),{targetReads:6,decisions:firstLocal,outcomeChecks:6});
  }
});
