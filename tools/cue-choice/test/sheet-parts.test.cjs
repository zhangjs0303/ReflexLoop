'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {encodePlane}=require('../sdk.cjs');
const {createSheetReader}=require('../sheet-reader.cjs');
const columns=['Name','Count'];
const initial=['11','12','13','14','21'];
const shadow=['22','12','13','14','21'];
const unknown=['23','12','13','14','21'];
function paint(headers,values,{alter=false,join=false,rename=false,flip=false}={}){
  const width=440,height=280,pixels=Buffer.alloc(3*width*height,255),lines=[];
  const entries=[headers,...values.map((v,i)=>[String.fromCharCode(65+i+(rename?10:0)),...[v].flat()])];
  entries.forEach((row,i)=>row.forEach((text,j)=>{
    const x=10+j*136,y=8+40*i;
    const pitch=join?9:12;
    for(let k=0;k<text.length;k++)for(let dy=0;dy<20;dy++)for(let dx=0;dx<9;dx++){
      const offset=3*((y+dy)*width+x+pitch*k+dx);
      const ink=flip&&i===1&&j===1&&dx===4&&dy===10?1:0;
      pixels.writeUIntBE(257*text.charCodeAt(k)+ink,offset,3);
    }
    lines.push({x,y,width:pitch*(text.length-1)+9,height:20,
      text:alter&&i===1&&j===1?'99':text,confidence:1});
  }));
  return {png:encodePlane({width,height,pixels}).png,scan:{width,height,lines}};
}
function reader(reuseParts=true,headers=columns){
  let scan,calls=0;
  const r=createSheetReader({columns:headers,reuseCells:true,reuseParts,recognize:()=>{calls++;return scan;}});
  return {reader:r,calls:()=>calls,async read(values,opts={}){
    const sample=paint(headers,values,opts);
    scan=sample.scan;
    const out=await r.read(sample.png);
    if(!opts.hold)out.accept();
    return out;
  }};
}
test('fresh integer combinations require an accepted shadow and two distinct reference texts',async()=>{
  const r=reader();
  await r.read(initial);
  const a=await r.read(shadow,{hold:true});
  assert.equal(a.stats.parts.checked,1);
  const before=await r.read(unknown,{hold:true});
  assert.equal(before.stats.ocr,true);
  assert.throws(a.accept,/stale/);
  const b=await r.read(shadow);
  assert.deepEqual(b.stats.parts,{composed:0,checked:1,audit:false});
  const x=await r.read(unknown);
  assert.equal(x.rows[0].values.Count,23);
  assert.equal(x.stats.ocr,false);
  assert.equal(x.stats.parts.composed,1);
  assert.equal(x.stats.hits,11);
  const y=await r.read(unknown);
  assert.equal(y.stats.parts.composed,1,'a composite never trains the word cache');
  assert.equal(r.calls(),4);
});
test('the fifth accepted composition requires a new OCR audit even after intervening exact reads',async()=>{
  const r=reader();
  await r.read(initial);await r.read(shadow);
  for(let i=0;i<4;i++){
    assert.equal((await r.read(unknown)).stats.ocr,false);
    await r.read(initial);
  }
  const audit=await r.read(unknown);
  assert.equal(audit.stats.ocr,true);
  assert.deepEqual(audit.stats.parts,{composed:0,checked:1,audit:true});
  assert.equal((await r.read(unknown)).stats.hits,12);
});
test('a contradictory shadow or audit retires the learned reader evidence',async()=>{
  for(const audit of [false,true]){
    const r=reader();
    await r.read(initial);
    if(audit){
      await r.read(shadow);
      for(let i=0;i<4;i++)await r.read(unknown);
    }
    await assert.rejects(r.read(audit?unknown:shadow,{alter:true}),/sheet-part-conflict/);
    const after=await r.read(unknown);
    assert.equal(after.stats.hits,0);
    assert.equal(after.stats.ocr,true);
    assert.equal(after.stats.parts.checked,0);
  }
});
test('one changed pixel, unfamiliar label, joined glyphs, new digit or insufficient evidence needs OCR',async()=>{
  for(const opt of [{flip:true},{rename:true},{join:true},{missing:true},{weak:true}]){
    const r=reader();
    await r.read(initial,{join:opt.join});await r.read(shadow,{join:opt.join});
    const values=[...unknown];
    if(opt.missing)values[0]='29';
    if(opt.weak){
      await r.read(['31',...initial.slice(1)]);
      values[0]='33';
    }
    const x=await r.read(values,opt);
    assert.equal(x.stats.ocr,true,JSON.stringify(opt));
  }
});
test('column identity and disabled reader prevent numeric transfer',async()=>{
  const r=reader(true,[...columns,'Other']);
  const pairs=values=>values.map(v=>[v,'11']);
  await r.read(pairs(initial));await r.read(pairs(shadow));
  const x=await r.read(unknown.map((v,i)=>[initial[i],v]));
  assert.equal(x.stats.ocr,true);
  assert.deepEqual(x.stats.parts,{composed:0,checked:0,audit:false});
  const plain=reader(false);
  await plain.read(initial);await plain.read(shadow);
  assert.equal((await plain.read(unknown)).stats.ocr,true);
  assert.throws(()=>createSheetReader({columns,recognize:()=>{},reuseParts:true}),/invalid-sheet-options/);
});
test('parts cannot turn an invalid calendar date into an accepted value',async()=>{
  const r=reader(), dates=ds=>ds.map(d=>'2026-02-'+d);
  await r.read(dates(['11','12','19','14','21']));
  await r.read(dates(shadow));
  await assert.rejects(r.read(dates(['29',...shadow.slice(1)])),/sheet-value/);
  assert.equal((await r.read(dates(initial))).stats.hits,0);
});
