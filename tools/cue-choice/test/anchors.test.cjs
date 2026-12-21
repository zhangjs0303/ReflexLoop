'use strict';
// Pure generated pixels and first-frame line boxes. No second transcript.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {encodePlane}=require('../sdk.cjs');
const {findTextAnchors}=require('../anchors.cjs');
const raster=(width=120,height=96)=>({width,height,pixels:Buffer.alloc(3*width*height,245)});
const label=(x=16,y=18,text='LEFT')=>({x,y,width:28,height:12,text,confidence:1});
const guard=l=>({x:l.x-4,y:l.y-4,width:l.width+8,height:l.height+8});
function paint(frame,l,color=0x102042){
  for(let y=l.y;y<l.y+l.height;y++)for(let x=l.x;x<l.x+l.width;x++)
    if((x-l.x)%4<2)frame.pixels.writeUIntBE(color,3*(y*frame.width+x),3);
  return frame;
}
const png=frame=>encodePlane(frame).png;
function match(source,lines,target){
  return findTextAnchors(png(source),{width:source.width,height:source.height,lines},png(target));
}
function refused(source,line,target,status){
  const [r]=match(source,[line],target);
  assert.equal(r.status,status);
  assert.equal(r.after,null);
}

test('unchanged and displaced captions preserve first-scan order with frozen four-pixel surrounds',()=>{
  const a=label(),b=label(28,68,'RIGHT'),later=label(88,51);
  const old=paint(paint(raster(),a),b,0xab1035);
  const current=paint(paint(raster(152,120),later),b,0xab1035);
  current.pixels.fill(4,0,400); // Unrelated motion in a different-sized frame.
  const rows=match(old,[b,a],current);
  assert.deepEqual(rows,[
    {index:0,status:'fixed',before:guard(b),after:guard(b)},
    {index:1,status:'moved',before:guard(a),after:guard(later)}
  ]);
  assert.ok(Object.isFrozen(rows));
  for(const r of rows)for(const o of [r,r.before,r.after])assert.ok(Object.isFrozen(o));
  assert.deepEqual(match(old,[],current),[]);
});

test('a matching row is insufficient when a different row, a margin or a single channel changed',()=>{
  const a=label(),source=paint(raster(),a);
  for(const [x,y] of [[a.x,a.y+7],[a.x+21,a.y+10],[a.x-4,a.y-4],[a.x+30,a.y+15]]){
    const target=paint(raster(),a);
    target.pixels[3*(target.width*y+x)+2]^=1;
    refused(source,a,target,'missing');
  }
  refused(source,a,raster(18,14),'missing');
  const almost=paint(raster(),a);
  almost.pixels[3*(almost.width*(a.y+6)+a.x)]^=1;
  const moved=label(60,64);
  paint(almost,moved);
  assert.deepEqual(match(source,[a],almost)[0].after,guard(moved));
});

test('translations preserve pixel alignment and row boundaries',()=>{
  const a=label(),source=paint(raster(),a),b=guard(a);
  for(const delta of [1,2,3*(source.width-b.x-8)]){
    const target=raster();
    for(let j=0;j<b.height;j++){
      const offset=3*((b.y+j)*source.width+b.x);
      source.pixels.copy(target.pixels,offset+delta,offset,offset+3*b.width);
    }
    refused(source,a,target,'missing');
  }
});

test('duplicate exact copies in either frame veto even a match at its old position',()=>{
  const a=label(),b=label(55,64);
  const single=paint(raster(),a),both=paint(paint(raster(),a),b);
  refused(both,a,single,'ambiguous');
  refused(single,a,both,'ambiguous');
  refused(both,a,both,'ambiguous');
  // A second copy close to other ink must not serve as a tie-breaker.
  both.pixels[3*(both.width*b.y+b.x-6)]=0;
  refused(single,a,both,'ambiguous');
});

test('the first transcript cannot assign a unique anchor to repeated names or intersecting labels',()=>{
  const a=label(),b=label(30,60,'ＬＥＦＴ');
  const old=paint(paint(raster(),a),b,0xb2054e);
  const repeated=match(old,[a,b],old);
  assert.deepEqual(repeated.map(r=>r.status),['ambiguous','ambiguous']);
  const intruder=label(a.x+a.width+3,a.y,'NEAR');
  const near=match(old,[a,intruder],old);
  assert.deepEqual(near.map(r=>r.status),['ambiguous','ambiguous']);
  assert.ok([...repeated,...near].every(r=>r.after===null));
});

test('weak evidence never produces a position, including clipped, flat or low contrast captions',()=>{
  const a=label(),old=paint(raster(),a);
  for(const confidence of [0,.8999,Infinity,NaN,1.01])
    refused(old,{...a,confidence},old,'weak');
  assert.equal(match(old,[{...a,confidence:.9}],old)[0].status,'fixed');
  for(const clipped of [label(3,30),label(12,2),label(89,15),label(17,81)]){
    const [r]=match(old,[clipped],old);
    assert.deepEqual(r,{index:0,status:'weak',before:null,after:null});
  }
  for(const color of [0xf5f5f5,0xeff0f1]){
    const weak=paint(raster(),a,color);
    refused(weak,a,weak,'weak');
  }
  const block=raster();
  for(let y=a.y;y<a.y+a.height;y++){
    const offset=3*(block.width*y+a.x);
    block.pixels.fill(0,offset,offset+3*a.width);
  }
  refused(block,a,block,'weak');
});

test('a nearby qualifier outside the exact four-pixel surround stops reuse on either side',()=>{
  const a=label(),old=paint(raster(),a);
  for(const x of [a.x-6,a.x+a.width+5]){
    const longer=paint(raster(),a);
    longer.pixels[3*(longer.width*(a.y+3)+x)]^=255;
    refused(old,a,longer,'weak');
    refused(longer,a,old,'weak');
  }
});

test('a repetitive candidate stream or oversized template cannot establish uniqueness under the budget',()=>{
  const a=label(),old=paint(raster(),a);
  const noise=raster(80,2400);
  paint(noise,{...a,y:0,height:2400});
  refused(old,a,noise,'budget');
  const big=raster(1060,1060);
  refused(big,{...a,width:1032,height:1032},old,'budget');
});

test('malformed image dimensions, unsafe geometry and accessor-based records are rejected',()=>{
  const image=png(raster()),a=label();
  const scan={width:120,height:96,lines:[a]};
  const run=s=>findTextAnchors(image,s,image);
  assert.throws(()=>run({...scan,width:121}));
  assert.throws(()=>run({...scan,lines:Array(513).fill(a)}));
  for(const patch of [{x:110},{y:-1},{width:0},{height:1.5}])
    assert.throws(()=>run({...scan,lines:[{...a,...patch}]}));
  let touched=false;
  assert.throws(()=>run({...scan,lines:[{...a,get text(){touched=true;return 'X';}}]}));
  assert.equal(touched,false);
  assert.throws(()=>findTextAnchors(image,scan,Buffer.alloc(80)));
});
