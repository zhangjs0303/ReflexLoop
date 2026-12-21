'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {image}=require('./raster.cjs');
const {rgbPlane}=require('../highlight.cjs');
const {draw,pairs}=require('./visual-match.test.cjs');
const {createSelectionRouter,createTargetRouter}=require('../target-router.cjs');

const goal='follow the highlighted origin';
const scope='private-work-area';
const top=i=>144+i*48;
const indicator=i=>({x:162,y:top(i)+18,width:12,height:12});
function picture(i,lit,mode){
  const f=rgbPlane(draw(i,lit));
  // A 12x12 test indicator and an unrelated edge elsewhere in each row.
  // The comparison changes a single pixel. Nothing is read from a live app.
  return image(f.width,f.height,(x,y)=>{
    const row=Math.floor((y-144)/48),dy=y-top(row);
    if(lit===row&&row>=0&&dy===24){
      if(x===163&&mode==='edge')return [239,255,255];
      if(x===163&&mode==='excess')return [200,255,255];
      if(x===166&&mode==='flat')return [239,255,255];
      if(x===195&&mode==='other-edge')return [239,255,255];
    }
    if(row>=0&&dy>=19&&dy<29&&((x>=163&&x<173)||(x>=195&&x<205)))
      return row===lit?[255,255,255]:[10,10,10];
    if(x===4&&y===8&&mode==='unrelated')return [99,99,99];
    const k=(y*f.width+x)*3;
    return [f.pixels[k],f.pixels[k+1],f.pixels[k+2]];
  });
}
function fixture(extra={},legacy=false){
  const log={decisions:0,acts:0,checks:0,reads:0},hook={};
  let frame,serial=0,i,lit,mode;
  const rows=()=>Array.from({length:5},(_,j)=>({x:0,y:top(j),width:224,height:48,text:'private-'+i+'-'+j}));
  function show(n,kind){
    i=n;lit=-1;mode=kind;
    frame={png:picture(n,-1),version:++serial};
  }
  const host={context:'preview',reversibleSurface:true,sessionKey:'private-window',guardedInput:true,
    capture(){return frame;},
    act(pin,p,{commit}){
      assert.equal(pin,frame);
      if(commit)assert.equal(commit(),true);
      log.acts++;
      lit=Math.floor((p.y-144)/48);
      return frame={png:picture(i,lit,mode),version:++serial};
    }};
  function decide(input,options){
    log.decisions++;
    assert.deepEqual(Object.keys(input).sort(),['goal','height','png','width']);
    assert.deepEqual(Object.keys(options),['signal']);
    return {op:'select',text:rows()[pairs[i][0]].text};
  }
  function readSelection(a,{signal}){
    assert.equal(a.version,frame.version);
    assert(a.png.equals(frame.png));
    signal.throwIfAborted();
    log.reads++;
    const v={group:'private-handle',rows:rows(),reference:rows()[pairs[i][0]].text,
      indicators:rows().map((_,j)=>indicator(j)),selected:lit};
    hook.edit?.(v,lit,log.reads);
    return v;
  }
  const config={host,decide,measure:true,readSelection,referenceGoal:goal,...extra};
  const router=legacy?createTargetRouter({host,decide,readTargets:rows,checkOutcome:()=>true}):createSelectionRouter(config);
  const run=(options={})=>router.run({goal,scope,allowLocal:true,...options});
  async function practice(){
    for(let i=0;i<5;i++){
      show(i);const r=await run();
      assert.deepEqual([r.status,r.route],['selected','agent'],JSON.stringify(r));
    }
  }
  return {log,hook,show,run,config,router,practice};
}

test('verified native indicator variation is local, bounded, one-shot, never learned',async()=>{
  const t=fixture();
  await t.practice();t.show(5,'edge');
  const s=await t.run({dispatchWithinMs:10000});
  assert.deepEqual([s.status,s.route,s.selection?.indicatorMatched],['selected','local',true],JSON.stringify(s));
  assert.equal(s.shadowAccepted,false);
  assert.equal(s.timing.reviews,0);
  assert.deepEqual(t.router.counts(),{decisions:5,targetReads:6,outcomeChecks:6,stateReads:12,reviews:0});
  assert.doesNotMatch(JSON.stringify(s),/private-|iVBOR|"(?:text|x|y|target|rows|reference|group)":/);
  t.hook.edit=v=>{delete v.indicators;};
  t.show(6,'edge');const stop=await t.run();
  assert.deepEqual([stop.status,stop.reason],['inspect','unexpected-effect']);
  t.show(7);assert.equal((await t.run()).reason,'needs-reset');
  assert.equal(t.log.acts,7);
});
test('original API never grants an edge exception, even with a positive host check',async()=>{
  const f=fixture({},true);await f.practice();f.show(5,'edge');
  const t=await f.run();
  assert.deepEqual([t.status,t.reason],['inspect','unexpected-effect']);
});
for(const mode of ['excess','flat','other-edge','unrelated']){
  test('semantic receipt cannot excuse '+mode,async()=>{
    const f=fixture();await f.practice();f.show(5,mode);
    const t=await f.run();
    assert.deepEqual([t.status,t.selection.indicatorMatched,t.route],['inspect',false,'local']);
    assert.equal(t.reason,mode==='unrelated'?'selection-changed':'unexpected-effect');
    assert.equal(f.log.acts,6);
  });
}
test('control changes, extra paint and a wrong state are checked even on a direct cold start',async()=>{
  for(const edit of [v=>v.group+='x',v=>v.rows[0].text+='a',v=>v.selected=-1,
    v=>v.selected=0,v=>v.indicators[0].x++,v=>v.reference+='!',
    v=>v.rows.reverse(),v=>v.selected=true,v=>v.rows[4].height--]){
    const f=fixture({direct:true});f.show(0);
    f.hook.edit=(v,lit)=>{if(lit>=0)edit(v);};
    const t=await f.run({allowLocal:false});
    assert.deepEqual([t.status,t.attempted,t.acceptedOutcome,f.log.acts],['inspect',true,false,1]);
    assert.equal((await f.run({allowLocal:false})).reason,'needs-reset');
  }
});
test('a contradiction is a veto before input, never a correction or model override',async()=>{
  for(const edit of [v=>v.selected=0,v=>v.reference=v.rows[2].text,
    v=>delete v.reference,v=>v.indicators[0].width=300,v=>v.group='',v=>v.rows[0].text=v.rows[1].text,
    v=>Object.defineProperty(v,'reference',{get(){assert.fail('getter');}})]){
    const f=fixture({verify:assert.fail});f.show(0);f.hook.edit=edit;
    assert.equal((await f.run()).attempted,false);
    assert.deepEqual([f.log.acts,f.log.decisions,f.router.counts().reviews],[0,1,0]);
  }
});
test('a rule with the wrong goal fails before input, or goes to a blind reviewer when configured',async()=>{
  const other='different instruction';
  const f=fixture();f.show(0);
  const reject=await f.run({goal:other});
  assert.deepEqual([reject.attempted,reject.reason],[false,'unverified-goal']);
  let called=0;
  const b=fixture({verify({goal,after,...extra},{signal}){
    assert.deepEqual(extra,{});assert.equal(goal,other);assert(Buffer.isBuffer(after));
    signal.throwIfAborted();called++;return true;
  }});
  b.show(0);const r=await b.run({goal:other});
  assert.deepEqual([r.status,r.selection.method,r.timing.reviews,called],['selected','review',1,1]);
  b.show(1);assert.equal((await b.run()).selection.method,'reference');
  assert.equal(called,1);
});
test('a reviewer has to return true, with the same panel still present after the await',async()=>{
  for(const verdict of [false,1,{complete:true},true]){
    const f=fixture({verify:async()=>verdict});
    f.show(0);f.hook.edit=(v,lit,count)=>{if(count===3)v.group='replaced';};
    const t=await f.run({goal:'independent'});
    assert.deepEqual([t.status,t.acceptedOutcome,f.log.acts],['inspect',false,1]);
  }
});
test('an independent owner veto overrides a reference match and no reviewer can rescue it',async()=>{
  const f=fixture({checkOutcome:async()=>false,verify:assert.fail});
  f.show(0);const r=await f.run();
  assert.deepEqual([r.status,r.reason,r.acceptedOutcome],['inspect','outcome-rejected',false]);
  const {referenceGoal,...unsafe}=f.config;
  const {checkOutcome,verify,...empty}=unsafe;
  assert.throws(()=>createSelectionRouter(empty));
  assert.throws(()=>createSelectionRouter({...empty,verify:1}));
  assert.throws(()=>createSelectionRouter({...empty,referenceGoal:''}));
});
