'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createDetailWatch}=require('../detail-watch.cjs');
const size={width:17,height:15};
const solid=(value=0)=>{
  const bytes=new Uint8Array(4*size.width*size.height).fill(value);
  for(let j=3;j<bytes.length;j+=4)bytes[j]=255;
  return bytes;
};
const row=(x,y,n,value,channel=0,data=solid())=>{
  const start=4*(y*size.width+x)+channel;
  for(let i=0;i<n;i++)data[start+i*4]=value;
  return data;
};

test('an overlapping tile detects a five-pixel change across a seam, or at the last partial tile',()=>{
  for(const [x,y] of [[0,0],[6,7],[12,14]])for(let channel=0;channel<3;channel++){
    const d=createDetailWatch(size);
    const push=(atMs,rgba)=>d.observe({atMs,id:64,rgba});
    assert.equal(push(0,solid()),null);
    assert.equal(push(1,row(x,y,4,255,channel)),null);
    assert.equal(push(2,row(x,y,5,39,channel)),null);
    const record=push(3,row(x,y,5,40,channel));
    assert.ok(record.x<=x&&record.x+record.width>x+4&&record.y<=y&&record.y+record.height>y);
    assert.deepEqual([record.changed,record.firstMs,record.atMs,record.id],[5,0,3,64]);
    assert.ok(Object.isFrozen(record));
    assert.equal(d.conflict(64),record);
    assert.equal(push(4,solid(255)),null);
    assert.equal(d.conflict(64),record);
  }
});

test('first reference survives caller reuse and drift, one alert per identity and private copies of both crops',()=>{
  const d=createDetailWatch(size);
  const a=solid();
  d.observe({id:1,atMs:0,rgba:a});a.fill(99);
  d.observe({id:2,atMs:1,rgba:solid(120)});
  for(const level of [8,16,24,32])assert.equal(d.observe({id:1,atMs:level,rgba:solid(level)}),null);
  const record=d.observe({id:1,atMs:40,rgba:solid(40)});
  assert.equal(record.changed,64);
  assert.equal(d.conflict(2),null);
  assert.equal(d.crop(2),null);
  const {before,after}=d.crop(1);
  assert.deepEqual([...before.slice(0,4)],[0,0,0,255]);
  assert.deepEqual([...after.slice(0,4)],[40,40,40,255]);
  before.fill(255);after.fill(255);
  assert.equal(d.crop(1).before[0],0);assert.equal(d.crop(1).after[0],40);
  d.reset();
  assert.equal(d.conflict(1),null);
  assert.equal(d.crop(1),null);
  assert.equal(d.observe({id:1,atMs:0,rgba:solid(80)}),null);
});

test('the clock and references survive invalid or shared frames, and isolated changes do not pool across the page',()=>{
  assert.throws(()=>createDetailWatch({width:1920,height:1080}));
  assert.throws(()=>createDetailWatch({width:7,height:12}));
  const d=createDetailWatch(size);
  const a=row(0,0,4,255,0,row(13,14,4,255));
  d.observe({id:1,atMs:100,rgba:solid()});
  for(const id of [0,65,1.2,'1'])assert.throws(()=>d.observe({id,atMs:300,rgba:a}));
  for(const atMs of [99,100,NaN,100.1])assert.throws(()=>d.observe({id:1,atMs,rgba:a}));
  for(const rgba of [null,a.slice(1),new Uint8Array(new SharedArrayBuffer(a.length)),solid().fill(0,-1)])
    assert.throws(()=>d.observe({id:1,atMs:300,rgba}));
  assert.equal(d.observe({id:1,atMs:200,rgba:a}),null);
  assert.equal(d.observe({id:1,atMs:300,rgba:solid(120)}).firstMs,100);
});
