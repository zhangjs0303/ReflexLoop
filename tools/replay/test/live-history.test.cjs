'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const {createLiveHistory}=require('../live-history.cjs');

function solid(n,tone){
  const a=new Uint8ClampedArray(n*4).fill(tone);
  for(let i=3;i<a.length;i+=4)a[i]=255;
  return a;
}
const make=tone=>({rgba:solid(128*72,tone),detail:solid(960*540,tone)});
const [a,b,c,d]=[0,72,144,216].map(make);
function stream(history=createLiveHistory()){
  let atMs=-100;
  function sample(view,step=100){return history.observe({...view,atMs:atMs+=step});}
  function hold(view,step=100){sample(view,step);sample(view);sample(view);return sample(view);}
  return {...history,sample,hold};
}
function forecast(){
  const s=stream();
  for(const v of [a,b,c,a,b,c,a])assert.equal(s.hold(v).alert,null);
  const prediction=s.hold(b);
  assert.deepEqual([prediction.next,prediction.recognitions,prediction.blocked],[3,2,false]);
  return s;
}

test('a small edit alerts even without a transition, then blocks the two following events',()=>{
  const s=stream(),same={rgba:a.rgba,detail:a.detail.slice()};
  const initial=s.hold(same);
  assert.equal(initial.recognitions,0);
  for(let x=100;x<105;x++)same.detail[4*(960*73+x)]=240;
  const row=s.sample(same);
  assert.deepEqual([row.event,row.blocked,row.id,row.recognitions],[null,true,1,0]);
  const hit=row.alert;
  assert.equal(hit.kind,'detail');
  assert.deepEqual([hit.firstMs,hit.atMs,hit.changed],[300,400,5]);
  assert.ok(hit.x<=100&&hit.x+hit.width>104&&hit.y<=73&&hit.y+hit.height>73);
  assert.ok(Object.isFrozen(hit)&&Object.isFrozen(row));
  for(const image of [same,a,same])assert.equal(s.sample(image).alert,null);
  assert.ok(s.hold(b).blocked&&s.hold(c).blocked);
  assert.equal(s.hold(d).blocked,false);
  const revisit=s.hold(a);
  assert.equal(revisit.alert.kind,'known');
  assert.equal(revisit.recognitions,1);
  assert.equal(s.sample(a).recognitions,1);
  assert.equal(s.report().alerts.length,2);
  s.gap();
  assert.equal(s.hold(b).blocked,false);
  assert.equal(s.hold(a).alert.kind,'known');
});

test('a contradiction vetoes a forecast once and a repeat flags it before the successor arrives',()=>{
  const s=forecast();
  const row=s.hold(d);
  assert.equal(row.event.verdict,'miss');
  assert.equal(row.alert.kind,'branch');
  assert.deepEqual([row.alert.a,row.alert.b,row.alert.prior,row.alert.id],[1,2,3,4]);
  assert.equal(s.sample(d).alert,null);
  s.gap();
  assert.equal(s.hold(a).blocked,false);
  const prior=s.hold(b);
  assert.deepEqual([prior.next,prior.alert.kind,prior.blocked],[null,'known',true]);
  assert.equal(s.sample(b).alert,null);
  assert.equal(s.report().totals.misses,1);
  assert.equal(s.report().alerts.length,2);
});

test('an early fork is detectable even without a forecast, a broken pair cannot complete a triple',()=>{
  const s=stream();
  for(const view of [a,b,c,a,b])s.hold(view);
  assert.equal(s.hold(d,251).alert,null);
  s.gap();s.hold(a);s.hold(b);
  const last=s.hold(d);
  assert.equal(last.event.expected,null);
  assert.equal(last.alert.kind,'branch');
});

test('manual and automatic gaps drop pending forecasts but retain learned transitions',()=>{
  for(const manual of [true,false]){
    const s=forecast();
    if(manual)s.gap();
    const fresh=s.hold(d,manual?100:251);
    assert.deepEqual([fresh.event.from,fresh.event.expected,fresh.blocked],[null,null,false]);
    s.gap();
    const f=s.hold(a);
    assert.deepEqual([f.next,f.event.order],[2,1]);
    assert.equal(s.hold(c).alert.kind,'miss');
    assert.equal(s.report().totals.breaks,2);
  }
});

test('ambiguous samples and animation count as unavailable without inventing a new identity',()=>{
  const s=stream();
  s.hold(a);s.hold(make(8));
  assert.equal(s.sample(c).blocked,true);
  const unknown=s.hold(make(4));
  assert.deepEqual([unknown.status,unknown.id,unknown.event,unknown.blocked],['uncertain',null,null,true]);
  assert.deepEqual(s.report().sampleCounts,{moving:10,stable:2,uncertain:1});
  assert.equal(s.hold(d).event.from,null);
});

test('invalid input cannot advance either clock or enroll an identity',()=>{
  const h=createLiveHistory();
  const frame={atMs:0,...a};
  for(const detail of [null,new Uint16Array(1),a.detail.slice(4),
    new Uint8Array(new SharedArrayBuffer(a.detail.length)),a.detail.slice().fill(0,-1)])
    assert.throws(()=>h.observe({...frame,detail}),/invalid-detail-raster/);
  assert.equal(h.report().sampleCount,0);
  h.observe(frame);
  assert.throws(()=>h.observe(frame),/nonmonotone-time/);
  assert.equal(h.report().sampleCount,1);
});

test('the browser build and Node expose the same pixel-free frozen reports and forget a cleared session',()=>{
  const context=vm.createContext({Uint8Array,Uint8ClampedArray});
  for(const name of ['transition-book','screen-sequence','branch-watch','detail-watch','live-history'])
    vm.runInContext(readFileSync(require.resolve('../'+name+'.cjs'),'utf8'),context);
  const reports=[];
  for(const api of [createLiveHistory,context.createLiveHistory]){
    const s=stream(api()),initial=s.report();
    for(const image of [a,b,c,a,b,d])s.hold({...image,title:'PRIVATE',name:'PRIVATE'});
    const report=s.report();
    assert.ok(report.events.length===6&&report.alerts.length===1);
    assert.ok(Object.isFrozen(report)&&Object.isFrozen(report.alerts)&&Object.isFrozen(report.events));
    assert.ok(Object.isFrozen(report.sampleCounts)&&Object.isFrozen(report.totals));
    const text=JSON.stringify(report);
    assert.doesNotMatch(text,/PRIVATE|rgba|data:|png|pixels|title|crop|filename/i);
    assert.ok(text.length<2500);
    reports.push(text);
    s.clear();
    assert.equal(JSON.stringify(s.report()),JSON.stringify(initial));
    assert.equal(s.observe({atMs:0,...a}).status,'moving');
    assert.equal(JSON.stringify(report),text);
  }
  assert.equal(reports[0],reports[1]);
});
