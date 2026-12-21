'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const {readFileSync}=require('node:fs');
const {createLiveHistory}=require('../live-history.cjs');
const {reviewObservation}=require('../watch-review.cjs');

function solid(n,tone){
  const data=new Uint8ClampedArray(n*4).fill(tone);
  for(let i=3;i<data.length;i+=4)data[i]=255;
  return data;
}
const [a,b,c,d]=[0,72,144,216].map(tone=>({
  rgba:solid(128*72,tone),detail:solid(960*540,tone)
}));
const edited={rgba:c.rgba,detail:c.detail.slice()};
for(let x=100;x<105;x++)edited.detail[4*(960*73+x)]=240;
function session(){
  const book=createLiveHistory();
  let atMs=0;
  function tick(view){
    const row=book.observe({atMs,...view});
    atMs+=100;
    return row;
  }
  function show(...views){
    let last;
    for(const view of views)for(let i=0;i<4;i++)last=tick(view);
    return last;
  }
  return {...book,show,tick,review:()=>reviewObservation(book.report())};
}
const loop=[a,b,c,a,b,c,a,b];
const empty={forecasts:0,matched:0,changed:0,unjudged:0,example:null};

test('no transition across a gap or after the last pending forecast',()=>{
  const s=session();
  assert.deepEqual(s.review(),empty);
  assert.equal(s.show(...loop).next,3);
  assert.deepEqual(s.review(),{...empty,unjudged:7});
  s.gap();
  assert.equal(s.show(a).next,2);
  assert.deepEqual(s.review(),{...empty,unjudged:7});
  s.show(c);
  assert.deepEqual(s.review(),{forecasts:1,matched:0,changed:1,unjudged:7,
    example:{kind:'miss',atMs:3900,from:1,expected:2,id:3}});
});

test('a changed detail invalidates a raw hit and excludes three outgoing forecasts',()=>{
  const s=session();
  s.show(...loop,c,a,b,edited,a,b,d);
  const report=s.report();
  assert.deepEqual(report.alerts.map(a=>a.kind),['detail','branch']);
  assert.equal(report.totals.hits,6);
  assert.equal(report.totals.misses,1);
  const r=s.review();
  assert.deepEqual(r,{forecasts:4,matched:3,changed:1,unjudged:10,
    example:{kind:'detail',atMs:4700,from:2,expected:3,id:3}});
  assert.equal(r.forecasts+r.unjudged,report.totals.edges);
});

test('a late warning belongs to its visit and repeated warnings never multiply a transition',()=>{
  const s=session();
  s.show(...loop,c);
  assert.equal(s.review().matched,1);
  assert.equal(s.tick(edited).event,null);
  const r=s.review();
  assert.deepEqual(r,{forecasts:1,matched:0,changed:1,unjudged:7,
    example:{kind:'detail',atMs:3600,from:2,expected:3,id:3}});
  const report=s.report(),warning=report.alerts[0];
  assert.deepEqual(reviewObservation({...report,alerts:[warning,warning]}),r);
  assert.ok(Object.isFrozen(r)&&Object.isFrozen(r.example));
  s.show(a,b,c);
  assert.equal(s.report().alerts.at(-1).kind,'known');
  assert.deepEqual(s.review(),{...r,unjudged:10});
  s.gap();
  s.show(a,b,c);
  assert.deepEqual(s.review(),{...r,forecasts:3,matched:1,changed:2,unjudged:10});
});

test('an early fork with no forecast stays unjudged, a forecasted fork counts once',()=>{
  const s=session();
  s.show(a,b,c,a,b,d);
  assert.equal(s.report().alerts[0].kind,'branch');
  assert.deepEqual(s.review(),{...empty,unjudged:5});
  const t=session();
  t.show(...loop,d);
  assert.deepEqual(t.review(),{forecasts:1,matched:0,changed:1,unjudged:7,
    example:{kind:'branch',atMs:3500,from:2,expected:3,id:4}});
});

test('browser and Node read the same report without retaining foreign fields or changing inputs',()=>{
  const s=session();
  s.show(...loop,d);
  const report=JSON.parse(JSON.stringify(s.report()));
  report.alerts[0].title='PRIVATE';
  const before=JSON.stringify(report),ctx=vm.createContext({});
  vm.runInContext(readFileSync(require.resolve('../watch-review.cjs'),'utf8'),ctx);
  const result=JSON.stringify(ctx.reviewObservation(report));
  assert.equal(result,JSON.stringify(s.review()));
  assert.doesNotMatch(result,/PRIVATE/);
  assert.equal(before,JSON.stringify(report));
  const alert=report.alerts[0];
  for(const change of [{id:1},{atMs:0},{kind:'PRIVATE'}])
    assert.throws(()=>reviewObservation({...report,alerts:[{...alert,...change}]}),/invalid-observation/);
  report.events[8].from=null;
  assert.throws(()=>reviewObservation(report),/invalid-observation/);
});
