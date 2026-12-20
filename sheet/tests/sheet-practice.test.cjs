'use strict';

// Offline edits of in-memory drafts only. No model, browser or wall-clock waits.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {create}=require('../src/sheet-practice.js');
const {serialize}=require('../src/tab-text.js');

const headers=['订单','城市','品名'];
const tsv=(rows,names=headers)=>serialize({headers:names,rows});
const pair=(key='001',value='杭州')=>tsv([[key,value,'笔'],[key,'','纸']]);
const lesson={group:'订单',column:'城市',from:0,to:1,approve:true};
function fixture() {
  let serial=0,stamp=20,wall=1000;
  const host=create({
    now:()=>stamp,
    wallNow:()=>wall,
    uuid:()=>'00000000-1111-4000-8000-'+String(++serial).padStart(12,'0')
  });
  return {host,at:n=>{stamp=n;},wallAt:n=>{wall=n;}};
}
function taught() {
  const f=fixture();
  f.host.load(pair());
  f.host.teach(lesson);
  return f;
}
function arm(host,duration=400) {
  const id=host.offer(duration).offerId;
  assert.equal(host.remote.arm(id).status,'armed');
  return id;
}

test('training needs owner approval, two adjacent cells, a genuine source and a single consistent group',()=>{
  const {host:h}=fixture();
  assert.throws(()=>h.output());
  assert.throws(()=>h.teach(lesson));
  const raw=tsv([['a','0','笔'],['a','','纸'],['a','','尺']]);
  h.load(raw);
  for(const change of [{approve:false},{approve:1},{group:'城市'},{group:'未知'},
    {column:'未知'},{from:0,to:2},{to:0},{to:3},{from:-1},{from:'0'},
    {from:1,to:0},{from:1,to:2},{column:'品名'}]) {
    assert.throws(()=>h.teach({...lesson,...change}));
    assert.equal(h.output(),raw);
    assert.equal(h.inspect().lesson,null);
  }
  for(const rows of [
    [['a','北京','笔'],['b','','纸']],
    [['','北京','笔'],['','','纸']],
    [['a',' ','笔'],['a','','纸']],
    [['a','北京','笔'],['a',' ','纸']],
    [['a','北京','笔'],['a','','纸'],['a','上海','尺']]
  ]) {
    h.load(tsv(rows));
    assert.throws(()=>h.teach(lesson));
    assert.throws(()=>h.offer());
    assert.equal(h.output(),tsv(rows));
  }
  h.load(raw);
  const result=h.teach(lesson);
  assert.deepEqual(result.lesson,{group:'订单',column:'城市',delta:1});
  assert.equal(result.written,1);
  assert.deepEqual(result.sheet.rows.map(row=>row[1]),['0','0','']);
  assert.equal(h.undo().lesson,null);
  assert.equal(h.output(),raw);
  assert.throws(()=>h.apply());
});

test('a conflict in the 500th row vetoes all copies for that key before any acknowledgement',()=>{
  const {host:h}=taught();
  const rows=Array.from({length:500},(_,i)=>['B','乙',String(i)]);
  rows[0]=['A','甲','0']; rows[1]=['A','','1']; rows[3]=['B','','3'];
  rows[499]=['A','丙','499'];
  arm(h);
  const seen=[];
  const s=h.load(tsv(rows),null,(row,col)=>{seen.push([row,col]);return true;});
  assert.deepEqual(seen,[[2,1],[3,1]]);
  assert.equal(s.written,1);
  assert.deepEqual(s.holds,[{to:1,column:1,reason:'conflict'}]);
  assert.equal(s.sheet.rows[1][1],'');
  assert.equal(s.sheet.rows[3][1],'乙');
  assert.equal(s.sheet.rows[499][1],'丙');
  assert.equal(h.undo().canUndo,false);
  assert.equal(h.output(),tsv(rows));
});

test('direction follows the demonstration, including upward chains, without backfilling across a break',()=>{
  const {host:h}=fixture();
  h.load(tsv([['a','','笔'],['a','杭州','纸']]));
  assert.equal(h.teach({...lesson,from:1,to:0}).lesson.delta,-1);
  const rows=[['a','','1'],['a','','2'],['a','苏州','3'],['a','','4'],['b','苏州','5']];
  h.load(tsv(rows));
  const s=h.apply();
  assert.deepEqual(s.edits,[
    {from:2,to:1,origin:2,column:1},{from:1,to:0,origin:2,column:1}
  ]);
  assert.deepEqual(s.sheet.rows.map(r=>r[1]),['苏州','苏州','苏州','','苏州']);
  assert.deepEqual(s.holds,[{to:3,column:1,reason:'boundary'}]);
  const undone=h.undo();
  assert.equal(undone.lesson.delta,-1);
  assert.equal(h.output(),tsv(rows));
});

test('exact keys, literal 0, empty runs, hidden characters and genuinely occupied destinations stay distinct',()=>{
  const {host:h}=taught();
  const rows=[
    ['001','0','a'],['001','','b'],['001','','c'],['1','','d'],
    ['1','0','e'],['1','','f'],['','值','g'],['','','h'],
    [' ','值','i'],[' ','','j'],['x\u200b','值','k'],['x\u200b','','l'],
    ['z',' ','m'],['z','','n'],['b','值','o'],['b',' ','p'],
    ['__proto__','上海','q'],['__proto__','','r']
  ];
  h.load(tsv(rows));
  const s=h.apply();
  assert.deepEqual(s.edits.map(x=>[x.from,x.to,x.origin]),[[0,1,0],[1,2,0],[4,5,4],[16,17,16]]);
  assert.deepEqual(s.holds.map(x=>[x.to,x.reason]),[
    [3,'boundary'],[7,'missing-key'],[9,'missing-key'],[11,'missing-key'],[13,'no-source']
  ]);
  const expected=rows.map(r=>r.slice());
  for(const i of [1,2,5])expected[i][1]='0';
  expected[17][1]='上海';
  assert.equal(h.output(),tsv(expected));
});

test('a fresh column order is resolved by name even with a look-alike pair in the old column',()=>{
  const {host:h}=taught();
  const newOrder=['城市','品名','订单'];
  const input=tsv([['台北','不可复制','Z'],['','','Z']],newOrder);
  arm(h);
  const result=h.load(input);
  assert.equal(result.written,1);
  assert.deepEqual(result.sheet.rows,[['台北','不可复制','Z'],['台北','','Z']]);
  assert.equal(result.edits[0].column,0);
  for(const names of [['城市','未知','订单'],['城市','订单'],['城市','品名','订单','多余']]) {
    const rows=[names.map(x=>x==='订单'?'Z':'资料'),names.map(x=>x==='订单'?'Z':'')];
    const body=tsv(rows,names);
    arm(h);
    const s=h.load(body,null,()=>assert.fail('must not press a cell'));
    assert.equal(s.reason,'schema');
    assert.equal(s.offerId,null);
    assert.equal(h.output(),body);
  }
  for(const dupe of ['城市',' 城市 ','城\u200b市']) {
    arm(h);
    assert.throws(()=>h.load('订单\t城市\t'+dupe+'\na\tx\tx'),/重复/);
    assert.equal(h.status().offerId,null);
    assert.equal(h.load(input).written,0);
  }
});

test('a remote receipt exposes no sheet text, and only the latest approved ID can arm exactly one paste',()=>{
  const {host:h}=taught();
  assert.deepEqual(Object.keys(h.remote).sort(),['arm','cancel','status']);
  const old=arm(h),fresh=h.offer().offerId;
  assert.notEqual(old,fresh);
  assert.deepEqual(h.remote.arm(old),{status:'offered',offerId:fresh,written:0,held:0});
  assert.equal(h.remote.cancel(old).offerId,fresh);
  h.remote.arm(fresh);
  const raw=pair('B','PrivateCellValue');
  const s=h.load(raw);
  assert.equal(s.sheet.rows[1][1],'PrivateCellValue');
  assert.deepEqual(h.remote.status(),{status:'done',offerId:null,written:1,held:0});
  assert.equal(h.remote.arm(fresh).status,'done');
  assert.equal(h.load(raw).written,0);
  assert.equal(h.output(),raw);
  const next=arm(h);
  assert.equal(h.remote.cancel(next).status,'canceled');
  assert.equal(h.load(raw).written,0);
  h.offer();
  assert.equal(h.load(raw).written,0);
  assert.equal(h.status().offerId,null);
});

test('expiration is exclusive at the deadline, survives rollback and cannot be evaded during rendering',()=>{
  for(const time of [40,19,NaN,Infinity]) {
    const {host:h,at}=taught();
    arm(h,20);at(time);
    const s=h.load(pair(),null,()=>assert.fail('expired input'));
    assert.equal(s.status,'expired');
    assert.equal(s.offerId,null);
    assert.equal(h.output(),pair());
  }
  const {host:h,at}=taught();
  arm(h,20);
  const s=h.load(pair(),()=>at(40),()=>assert.fail('expired during render'));
  assert.equal(s.status,'expired');
  assert.equal(h.output(),pair());
  for(const ttl of [0,-1,60001,NaN,Infinity,'10']){
    const token=arm(h);
    assert.throws(()=>h.offer(ttl));
    assert.equal(h.arm(token).offerId,null);
    assert.equal(h.load(pair()).written,0);
  }
});

test('the local countdown includes provider latency and sleep, never extends on arm and stays out of receipts',()=>{
  const {host:h,at,wallAt}=taught();
  const first=h.offer().offerId;
  assert.equal(h.inspect().remainingMs,60000);
  at(55020);
  assert.deepEqual(h.remote.arm(first),{status:'armed',offerId:first,written:0,held:0});
  assert.equal(h.inspect().remainingMs,5000);
  wallAt(60999);
  assert.equal(h.inspect().remainingMs,1);
  wallAt(61000);
  assert.equal(h.load(pair(),null,()=>assert.fail('slept through deadline')).status,'expired');
  assert.equal(h.inspect().remainingMs,0);
  for(const bad of [60999,NaN,Infinity]){
    wallAt(61000);
    const ref=h.offer().offerId;
    wallAt(bad);
    assert.equal(h.arm(ref).status,'expired');
    assert.equal(h.inspect().remainingMs,0);
  }
});

test('late refusal, a thrown acknowledgement or expiration rolls back even a partially checked chain',()=>{
  for(const mode of ['deny','throw','expire','cancel','async']) {
    const {host:h,at}=taught(),token=arm(h,20);
    const raw=tsv([['C','北京','一'],['C','','二'],['C','','三']]);
    const seen=[];
    const act=()=>h.load(raw,observed=>assert.equal(observed.status,'running'),(r,c,value,rev)=>{
      assert.equal(h.inspect().revision,rev);
      assert.equal(h.output(),raw);
      seen.push([r,c,value]);
      if(seen.length===4){
        if(mode==='throw')throw Error('receipt');
        if(mode==='expire')at(40);
        if(mode==='cancel')h.cancel(token);
        if(mode==='deny')return false;
        if(mode==='async')return Promise.resolve(true);
      }
      return true;
    });
    if(mode==='throw')assert.throws(act,/receipt/);else act();
    assert.deepEqual(seen,[[0,1,'北京'],[1,1,''],[1,1,''],[2,1,'']]);
    assert.equal(h.output(),raw);
    assert.equal(h.inspect().canUndo,false);
    assert.equal(h.status().offerId,null);
    assert.equal(h.status().written,0);
    assert.equal(h.status().status,mode==='cancel'?'canceled':mode==='expire'?'expired':'held');
  }
});

test('old callbacks cannot write after an A to B to A rebound, a same-shape value change or a rejected paste',()=>{
  const a=pair('a','甲'),b=pair('a','乙');
  for(const mode of ['rebound','change','invalid','undo','forget','clear']) {
    const {host:h}=taught(),token=arm(h);
    let calls=0;
    const s=h.load(a,null,()=>{
      calls++;
      if(mode==='rebound'){h.load(b);h.load(a);}
      if(mode==='change')h.load(b);
      if(mode==='invalid')assert.throws(()=>h.load('bad'));
      if(mode==='undo')h.undo();
      if(mode==='forget')h.forget();
      if(mode==='clear')h.clear();
      return true;
    });
    assert.equal(calls,1);
    assert.equal(s.written,0);
    assert.equal(h.arm(token).offerId,null);
    if(mode==='clear')assert.equal(h.inspect().sheet,null);
    else assert.equal(h.output(),mode==='change'?b:a);
    assert.equal(h.load(a).written,0);
  }
});

test('undo of the training pair revokes the lesson even after a no-op or parse error changes the display reason',()=>{
  for(const mode of ['nothing','invalid']) {
    const {host:h}=taught();
    if(mode==='nothing')assert.equal(h.apply().reason,'nothing');
    else assert.throws(()=>h.load('bad'));
    assert.equal(h.inspect().canUndo,true);
    const s=h.undo();
    assert.equal(h.output(),pair());
    assert.equal(s.lesson,null);
    assert.throws(()=>h.offer());
    assert.throws(()=>h.apply());
  }
});

test('undo of a replacement lesson restores the original direction but never restores an old permit',()=>{
  const {host:h}=taught();
  const input=tsv([['A','','上'],['A','南京','下']]);
  h.load(input);
  const previous=arm(h);
  const next=h.teach({...lesson,from:1,to:0});
  assert.equal(next.lesson.delta,-1);
  const interim=arm(h);
  const result=h.undo();
  assert.equal(result.lesson.delta,1);
  assert.equal(h.output(),input);
  assert.equal(h.arm(previous).offerId,null);
  assert.equal(h.arm(interim).offerId,null);
  assert.equal(h.load(pair()).written,0);
  assert.equal(h.apply().written,1);
});

test('the table, its nested cells, lesson and edit receipts cannot be mutated by a caller',()=>{
  const {host:h}=taught();
  const snapshot=h.inspect(),original=h.output();
  for(const item of [snapshot,snapshot.lesson,snapshot.edits,snapshot.edits[0],
    snapshot.sheet,snapshot.sheet.headers,snapshot.sheet.rows,snapshot.sheet.rows[0]])assert(Object.isFrozen(item));
  assert.throws(()=>{snapshot.sheet.rows[0][1]='篡改';},TypeError);
  assert.equal(h.output(),original);
  h.clear();
  assert.equal(h.inspect().lesson,null);
  assert.throws(()=>h.output());
});

test('UTF-8 expansion including TSV quotes is checked before a batch can press a single cell',()=>{
  const {host:h}=taught();
  // Raw cell contents would fit. Doubling the quotes takes this over 1 MiB.
  const value='京"\t'.repeat(360);
  const rows=Array.from({length:500},(_,i)=>['G',i===0?value:'',String(i)]);
  const raw=tsv(rows);
  assert(Buffer.byteLength(raw)<1048576);
  assert.throws(()=>tsv(rows.map(([group,,n])=>[group,value,n])),/1 MiB/);
  const old=arm(h);
  let calls=0;
  assert.throws(()=>h.load(raw,null,()=>{calls++;return true;}),/1 MiB/);
  assert.equal(calls,0);
  assert.equal(h.output(),raw);
  assert.equal(h.inspect().canUndo,false);
  assert.deepEqual(h.arm(old),{status:'held',offerId:null,written:0,held:0});
  assert.throws(()=>h.apply(),/1 MiB/);
  assert.equal(h.output(),raw);
});

test('the exact byte limit is accepted and even a one-byte excess leaves the incoming draft unchanged',()=>{
  const {host:h}=taught();
  const value='北"京\t\n'.repeat(300),cap=1024*1024;
  const make=(tail,filled)=>tsv([['a',value,''],['a',filled?value:'',tail]]);
  const tail='x'.repeat(cap-Buffer.byteLength(make('',true)));
  const incoming=make(tail,false),expected=make(tail,true);
  assert.equal(Buffer.byteLength(expected),cap);
  arm(h);
  assert.equal(h.load(incoming).written,1);
  assert.equal(h.output(),expected);
  h.undo();
  assert.equal(h.output(),incoming);
  const over=make(tail+'x',false);
  h.load(over);
  assert.throws(()=>h.apply(),/1 MiB/);
  assert.equal(h.output(),over);
});
