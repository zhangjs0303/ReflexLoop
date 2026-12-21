'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {learnPair}=require('../switch-pixels.cjs');
const {encodePlane,rgbPlane}=require('../sdk.cjs');

// All evidence here is generated locally. Two appearances use deliberately
// unrelated colours and texture. Neither is assigned an on/off meaning.
const frame=(width=96,height=64)=>({width,height,pixels:Buffer.alloc(width*height*3,240)});
const clone=f=>({...f,pixels:Buffer.from(f.pixels)});
const box=(x=12,y=14,state='A',width=20,height=10)=>({x,y,width,height,state});
function put(f,x,y,color){
  f.pixels.writeUIntBE(color,3*(y*f.width+x),3);
}
function draw(f,r){
  const a=r.state==='A';
  for(let y=0;y<r.height;y++)for(let x=0;x<r.width;x++){
    const mark=x>=2&&x<=4&&y>=1&&y<r.height-1;
    put(f,x+r.x,y+r.y,a?(mark?0xe5a636:0x230025):(mark?0x335579:0xccffd0));
  }
  return f;
}
function layout(...boxes){return boxes.reduce(draw,frame());}
function fixture(){
  const a=layout(box()),b=layout(box(12,14,'B')),c=clone(a);
  return {a,b,c,pair:learnPair(a,b,c)};
}

test('an exact round trip learns two patterns, preserves pixels and returns immutable bounds',()=>{
  const {a,b,c,pair}=fixture();
  const rows=pair.find(rgbPlane(encodePlane(a).png));
  assert.deepEqual(pair.origin,{x:12,y:14,width:20,height:10});
  assert.deepEqual(rows,[box()]);
  assert.deepEqual(pair.find(b),[box(12,14,'B')]);
  assert.equal(pair.verify(a,b,rows[0]),true);
  assert.equal(pair.verify(b,c,pair.find(b)[0]),true);
  assert.deepEqual(a,c);
  for(const value of [pair,pair.origin,rows,rows[0]])assert.ok(Object.isFrozen(value));
  a.pixels.fill(0);b.pixels.fill(0);c.pixels.fill(0);
  assert.deepEqual(pair.find(layout(box())),[box()]);
  assert.deepEqual(pair.find(layout(box(12,14,'B'))),[box(12,14,'B')]);
});

test('multiple copies in either state transfer across layout and screen size in y,x order',()=>{
  const {pair}=fixture(),rows=[box(100,5,'B'),box(6,34,'B'),box(87,34),box(115,86)];
  const before=[...rows].reverse().reduce(draw,frame(151,110));
  const after=draw(clone(before),{...rows[2],state:'B'});
  assert.deepEqual(pair.find(before),rows);
  assert.equal(pair.verify(before,after,rows[2]),true);
  assert.equal(pair.verify(before,after,rows[3]),false);
  assert.equal(pair.verify(before,after,rows[0]),false);
  assert.equal(pair.verify(before,after,{...rows[2],state:'B'}),false);
  assert.equal(pair.verify(after,before,{...rows[2],state:'B'}),true);
  assert.deepEqual(pair.find(frame()),[]);
  assert.deepEqual(pair.find(frame(1,1)),[]);
});

test('clipping, row wraparound, byte offsets, altered interiors or any side of the margin veto a copy',()=>{
  const {a,b,pair}=fixture();
  for(const [x,y] of [[12,14],[30,19],[31,23],[10,17],[33,19],[13,12],[19,25],[10,12],[33,25]]){
    const changed=clone(a);
    changed.pixels[3*(y*a.width+x)+2]^=1;
    assert.deepEqual(pair.find(changed),[]);
    assert.equal(pair.verify(changed,b,box()),false);
  }
  // A byte-perfect match straddling a scanline is not a rectangle.
  for(const delta of [1,2,3*(a.width-20)]){
    const shifted=frame();
    a.pixels.copy(shifted.pixels,delta);
    assert.deepEqual(pair.find(shifted),[]);
  }
  assert.deepEqual(pair.find(layout(box(1,22))),[]);
  const outside=clone(a);
  outside.pixels[3*(a.width*17+9)]^=1;
  assert.deepEqual(pair.find(outside),[box()]);
  assert.equal(pair.verify(outside,b,box()),false);
});

test('a receipt must change precisely one complete requested item and leave all other bytes alone',()=>{
  const {pair}=fixture();
  const left=box(),right=box(57,14),newLeft={...left,state:'B'},newRight={...right,state:'B'};
  const before=layout(left,right),after=layout(newLeft,right);
  assert.equal(pair.verify(before,after,left),true);
  for(const wrong of [before,layout(left,newRight),layout(newLeft,newRight),frame(64,96),null]){
    assert.equal(pair.verify(before,wrong,left),false);
  }
  for(const [x,y] of [[1,1],[95,63],[10,14],[17,15],[69,16]]){
    const drift=clone(after);
    drift.pixels[3*(y*after.width+x)]^=1;
    assert.equal(pair.verify(before,drift,left),false);
  }
  for(const bad of [null,{},pair.origin,{...left,width:19},{...left,x:13},{...left,y:14.01},
    {...left,state:'b'},{...left,state:undefined},Object.create(left)]){
    assert.equal(pair.verify(before,after,bad),false);
  }
});

test('restoration is global and exact, with a bounded single connected change and sufficient margins',()=>{
  const {a,b,c}=fixture(),other=clone(c);
  other.pixels[0]++;
  assert.throws(()=>learnPair(a,b,other),{code:'switch-not-restored'});
  assert.throws(()=>learnPair(a,b,frame(64,96)),{code:'switch-not-restored'});
  assert.throws(()=>learnPair(a,b,b),{code:'switch-not-restored'});
  assert.throws(()=>learnPair(a,a,c));
  const tiny=clone(a);tiny.pixels[24]^=1;
  assert.throws(()=>learnPair(a,tiny,c));
  for(const r of [box(1,12),box(21,1),box(3,3,'A',58,35),box(8,8,'A',2,8)]){
    const first=layout(r);
    assert.throws(()=>learnPair(first,layout({...r,state:'B'}),clone(first)));
  }
  const huge=box(10,14,'A',512,130),first=draw(frame(1024,768),huge);
  assert.throws(()=>learnPair(first,draw(frame(1024,768),{...huge,state:'B'}),clone(first)));
  // Two equal controls in one compact box would pass an area-only check.
  const second=box(12,26),base=layout(box(),second);
  assert.throws(()=>learnPair(base,layout(box(12,14,'B'),{...second,state:'B'}),clone(base)),
    {code:'disconnected-switch-effect'});
  const stray=clone(b);put(stray,16,25,0x010101);
  assert.throws(()=>learnPair(a,stray,c),{code:'disconnected-switch-effect'});
});

test('a flat colour change or faint disturbance cannot define a recognizable two-state object',()=>{
  for(const shape of ['rectangle','circle','faint']){
    const a=frame(),b=frame();
    for(let y=10;y<30;y++)for(let x=30;x<50;x++){
      if(shape==='circle'&&(x-40)**2+(y-20)**2>81)continue;
      put(a,x,y,0x121212);
      put(b,x,y,shape==='faint'?0x131215:0xfc2f44);
    }
    assert.throws(()=>learnPair(a,b,clone(a)));
  }
});

test('colliding surrounds and exhausted candidate budgets refuse the entire result',()=>{
  const {pair}=fixture();
  // Both switches fit, but a shared one-pixel margin is ambiguous.
  assert.throws(()=>pair.find(layout(box(),box(35,14,'B'))),{code:'overlapping-switch-patterns'});
  const a=layout(box(),box(35,14,'B')),b=layout(box(12,14,'B'),box(35,14,'B'));
  assert.throws(()=>learnPair(a,b,clone(a)),{code:'overlapping-switch-patterns'});
  assert.equal(pair.verify(a,b,box()),false);
  assert.equal(pair.find(layout(box(),box(36,14,'B'))).length,2);
  const many=frame(500,130);
  for(let k=0;k<128;k++)draw(many,box(2+25*(k%20),2+15*Math.floor(k/20),k%2?'B':'A'));
  assert.equal(pair.find(many).length,128);
  draw(many,box(202,92));
  assert.throws(()=>pair.find(many),{code:'switch-search-budget'});
  // Many matching row keys and no valid patch. Incomplete search must throw.
  const repeated=frame(1024,256);
  for(let y=0;y<repeated.height;y++)for(let x=2;x<1000;x+=25){
    for(let j=0;j<20;j++)put(repeated,x+j,y,j>=2&&j<=4?0xe5a636:0x230025);
  }
  assert.throws(()=>pair.find(repeated),{code:'switch-search-budget'});
});

test('malformed planes, proxies and ambiguous data descriptors never become receipts',()=>{
  const {pair,a,b}=fixture();
  let hits=0;
  const reader=()=>{hits++;return 1;};
  const malformed=[null,{...a,width:0},{...a,width:1.5},{...a,height:8193},
    {...a,pixels:new Uint8Array(a.pixels)},{...a,pixels:a.pixels.subarray(1)},
    {...a,pixels:Buffer.from(new SharedArrayBuffer(a.pixels.length))},
    {...a,pixels:new Proxy(a.pixels,{get:reader})},new Proxy(a,{get:reader}),
    Object.defineProperty({...a},'width',{get:reader})];
  for(const f of malformed){
    assert.throws(()=>pair.find(f));
    assert.throws(()=>learnPair(a,b,f));
    assert.equal(pair.verify(a,f,box()),false);
  }
  assert.equal(pair.verify(a,b,Object.defineProperty(box(),'state',{get:reader})),false);
  assert.equal(hits,0);
});
