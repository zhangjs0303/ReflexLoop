'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {create}=require('../src/sheet-practice.js');
const {serialize}=require('../src/tab-text.js');
const names=['单号','城市','货物','数量'];
const table=(rows,headers=names)=>serialize({headers,rows});
const lesson={group:'单号',column:'城市',from:0,to:1,approve:true};
const demo=table([['1','甲','桌子','2'],['1','','桌腿','1']]);
const input=[
  ['L','北京','原物','2'],['L','','退货','6'],['L','','备用','1'],
  ['M','上海','原物','2'],['M','','加购','6'],['M','','普通','1'],
  ['Q','合肥','原物','1'],['Q','','正常','1']
];
function ready(up=false){
  const h=create();h.load(up?table([['1','','桌腿','1'],['1','甲','桌子','2']]):demo);
  h.teach(up?{...lesson,from:1,to:0}:lesson);
  assert.equal(h.inspect().canCorrect,false);
  h.load(table(up?input.slice().reverse():input));h.apply();return h;
}
const update=(h,to,kind='reject',field=null)=>({kind,field,to,revision:h.inspect().revision,approve:true});
const values=h=>h.inspect().sheet.rows.map(r=>r[1]);
const valid=['北京','北京','北京','上海','上海','上海','合肥','合肥'];
const blocked=['北京','','','上海','','','合肥','合肥'];
const refined=['北京','','','上海','上海','上海','合肥','合肥'];

test('preview is inert, correction retracts only dependent edits, and narrowing restores a full chain',()=>{
  const h=ready();const v=update(h,1),before=h.output();
  const p=h.previewFeedback(v);
  assert.deepEqual(p.removed,[1,2,4,5]);assert.deepEqual(p.added,[]);
  assert.equal(h.output(),before);assert.deepEqual(h.inspect().rules,[]);
  assert.throws(()=>h.feedback({...v,approve:false}));
  const clicks=[];
  let s=h.feedback(v,(r,c,val)=>{clicks.push([r,c,val]);return true});
  assert.deepEqual(clicks,[[1,1,'北京'],[2,1,'北京'],[4,1,'上海'],[5,1,'上海']]);
  assert.deepEqual(values(h),blocked);
  assert.deepEqual(s.holds.map(h=>h.reason),['exclude','no-source','uncertain','no-source']);
  assert.throws(()=>h.feedback(v));assert.throws(()=>h.feedback(update(h,1,'allow')));
  const confirm=update(h,4,'allow');
  assert.deepEqual(h.previewFeedback(confirm).added,[4,5]);
  s=h.feedback(confirm);assert.deepEqual(values(h),refined);
  assert.deepEqual(s.rules,[[{field:'货物',value:'退货'}]]);
  assert(Object.isFrozen(s.rules[0][0]));assert.throws(()=>{s.rules[0][0].value='X'});
  s=h.undo();assert.deepEqual(values(h),blocked);
  assert.equal(s.rules[0].length,2);assert(s.canCorrect);assert(!s.canUndo);
});

test('explicit criterion and upward copy stop a cascade in the right direction',()=>{
  const h=ready(true);
  assert.deepEqual(values(h),valid.slice().reverse());
  const v=update(h,6,'reject','货物');
  assert.deepEqual(h.previewFeedback(v).removed,[6,5]);
  h.feedback(v);assert.deepEqual(values(h),refined.slice().reverse());
  assert.deepEqual(h.undo().rules,[]);assert.deepEqual(values(h),valid.slice().reverse());
});

test('header order and group IDs can change, original nonblank values and conflicts remain protected',()=>{
  const h=ready();
  h.feedback(update(h,1));h.feedback(update(h,4,'allow'));
  const raw=table([
    ['9','A','西安','原物'],['12','A','','退货'],['1','A','','不跳过'],
    ['1','B','成都','退货'],['6','B','','加购'],['1','C','南京','退货'],
    ['1','C','合肥','加购'],['2','C','','正常']
  ],['数量','单号','城市','货物']);
  h.arm(h.offer().offerId);const s=h.load(raw);
  assert.deepEqual(s.sheet.rows.map(r=>r[2]),['西安','','','成都','成都','南京','合肥','']);
  assert.deepEqual(s.holds.map(h=>h.reason),['exclude','no-source','conflict']);
  assert.deepEqual(h.remote.status(),{status:'done',offerId:null,written:1,held:3});
  assert.deepEqual(Object.keys(h.remote).sort(),['arm','cancel','status']);
  assert.deepEqual(h.forget().rules,[]);
});

test('partial match alone can be confirmed on a new sheet with zero prior edits',()=>{
  const h=ready();h.feedback(update(h,1));h.load(table(input.slice(3,5)));
  const s=h.apply();assert(s.canCorrect);assert.equal(s.written,0);
  assert.equal(s.holds[0].reason,'uncertain');
  assert.equal(h.feedback(update(h,1,'allow')).written,1);
  h.undo();assert.deepEqual(values(h),['上海','']);assert.equal(h.inspect().holds[0].reason,'uncertain');
});

test('stale, missing, reentrant or unacknowledged corrections cannot leak into another load or grant',()=>{
  for(const mode of ['grant','lost','clear','replaced','undo','throw']){
    const h=ready(),v=update(h,1),before=h.output();
    if(mode==='grant'){
      const id=h.offer().offerId;h.arm(id);
      assert.throws(()=>h.feedback(v));assert.equal(h.status().offerId,id);
      h.cancel(id);
    }else{
      assert.throws(()=>h.feedback(v,()=>{
        if(mode==='clear')h.clear();
        if(mode==='replaced')h.load(demo);
        if(mode==='undo')h.undo();
        if(mode==='throw')throw Error('dropped');
        return mode!=='lost';
      }));
    }
    assert.deepEqual(h.inspect().rules,[]);
    if(mode==='clear')assert.equal(h.inspect().sheet,null);
    else if(mode==='replaced')assert.equal(h.output(),demo);
    else if(mode==='undo')assert.equal(h.output(),table(input));
    else assert.equal(h.output(),before);
  }
});

test('no unrelated column is a safe refusal, never an implicit whole-sheet rule',()=>{
  const h=create();h.load('单号\t城市\n01\t西安\n01\t');h.teach(lesson);
  h.load('城市\t单号\n厦门\t03\n\t03');h.apply();const before=h.output();
  assert.throws(()=>h.feedback(update(h,1)));
  assert.equal(h.output(),before);assert.deepEqual(h.inspect().rules,[]);
});
