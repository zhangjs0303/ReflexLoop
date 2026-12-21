'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createPaintProbe,phaseOf,readPaint,outsidePaint}=require('../pixel-paint.cjs');

// Give each pixel a packed RGB value. Offsets in fixtures count pixels,
// not bytes, so a change on either side of a row boundary is unambiguous.
function frame(changes=[],width=8,height=6){
  const pixels=Buffer.alloc(3*width*height,0x42);
  for(const [index,rgb] of changes)pixels.writeUIntBE(rgb,index*3,3);
  return {width,height,pixels};
}
const A=frame(),B=frame([[31,0x80ff00],[32,0]]),C=frame([[2,0xffffff],[32,0]]);
function finish(...frames){
  const probe=createPaintProbe(frames[0]);
  for(const sample of frames.slice(1,-1))assert.equal(probe.add(sample).status,'sampling');
  const result=probe.add(frames.at(-1));
  assert.equal(result.status,'ready');
  assert.equal(probe.add(frames[0]).status,'reject');
  return result.book;
}
function rejects(...frames){
  const probe=createPaintProbe(frames[0]);
  for(const sample of frames.slice(1,-1))assert.equal(probe.add(sample).status,'sampling');
  assert.equal(probe.add(frames.at(-1)).status,'reject');
  assert.equal(probe.add(frames[0]).status,'reject');
}

test('only two complete cycles count, even when phases dwell for different numbers of reads',()=>{
  const book=finish(A,A,A,B,B,C,A,A,B,C,C,C,A);
  assert.deepEqual([...book.indices],[6,93,96]);
  assert.deepEqual(book.patterns.map(p=>[...p]),[
    [0x424242,0x424242,0x424242],
    [0x424242,0x80ff00,0],
    [0xffffff,0x424242,0]
  ]);
  assert.deepEqual([A,B,C].map(sample=>phaseOf(book,sample)),[0,1,2]);
  const idle=createPaintProbe(A);
  for(let i=0;i<25;i++)assert.equal(idle.add(frame()).status,'sampling');
});

test('a collection of valid individual colors cannot stand in for a complete joint state',()=>{
  const book=finish(A,B,C,A,B,C,A);
  for(const wrong of [
    frame([[2,0xffffff],[31,0x80ff00],[32,0]]), // combine C and B
    frame([[31,0x80ff00]]),                      // B without its second change
    frame([[31,0x80ff01],[32,0]])                // one channel off by one
  ]){
    assert.equal(phaseOf(book,wrong),-1);
    assert.equal(readPaint(book,wrong),null);
  }
});

test('canonicalization touches only observed offsets and leaves all input bytes intact',()=>{
  const original=[A,B,C].map(f=>Buffer.from(f.pixels));
  const book=finish(A,B,C,A,B,C,A);
  const extra=[16,0x112233],expected=frame([extra]);
  for(const array of [Buffer,Uint8Array,Uint8ClampedArray]){
    const input=frame([[31,0x80ff00],[32,0],extra]);
    const raw={...input,pixels:array.from(input.pixels)};
    const normalized=readPaint(book,raw);
    assert.equal(normalized.phase,1);
    assert.deepEqual(Buffer.from(normalized.frame.pixels),expected.pixels);
    assert.notEqual(normalized.frame.pixels,raw.pixels);
    normalized.frame.pixels.fill(0);
    assert.deepEqual(Buffer.from(raw.pixels),input.pixels);
    assert.equal(phaseOf(book,raw),1);
  }
  assert.deepEqual(readPaint(book,expected).frame,expected);
  assert.deepEqual([A.pixels,B.pixels,C.pixels],original);
});

test('irregular ordering, a new phase on replay or a changed recurring phase rejects permanently',()=>{
  rejects(A,B,C,B);
  rejects(A,B,C,A,C);
  rejects(A,B,C,A,B,A);
  rejects(A,B,A,B,C);
  rejects(A,B,A,frame([[31,0x80ff00],[32,1]]));
  rejects(A,B,C,A,B,frame([[2,0xffffff],[32,0],[1,0]]));
});

test('the initial pose counts toward the six-phase cap',()=>{
  const phases=Array.from({length:7},(_,i)=>frame([[1,i]]));
  const six=phases.slice(0,6);
  const book=finish(...six,...six,six[0]);
  assert.equal(book.patterns.length,6);
  assert.deepEqual(phases.map(p=>phaseOf(book,p)),[0,1,2,3,4,5,-1]);
  rejects(...phases);
});

test('the area bound counts the union of changing pixels across all states and rounds down',()=>{
  // floor(5*5/8) = 3. Each sample separately changes at most two pixels.
  const a=frame([],5,5),b=frame([[0,0],[1,0]],5,5);
  const c=frame([[1,1],[24,0]],5,5),d=frame([[2,0],[24,0]],5,5);
  assert.equal(finish(a,b,c,a,b,c,a).indices.length,3);
  rejects(a,b,d);
  rejects(frame([],3,2),frame([[0,0]],3,2));
});

test('the absolute 65,536-pixel cap also applies when an eighth of the frame is larger',()=>{
  const a=frame([],1024,520),b=frame([],1024,520);
  b.pixels.fill(0,0,3*65536);
  const book=finish(a,b,a,b,a);
  assert.equal(book.indices.length,65536);
  assert.equal(phaseOf(book,b),1);
  const extra=frame([[65536,0]],1024,520);
  rejects(a,b,extra);
});

test('same byte count with new geometry cannot form a cycle or match an existing state',()=>{
  const cut={...B,pixels:B.pixels.subarray(0,3)};
  assert.throws(()=>createPaintProbe(cut));
  rejects(A,cut);
  assert.equal(readPaint(finish(A,B,A,B,A),cut),null);
  const reshaped={...B,width:6,height:8};
  rejects(A,reshaped);
  rejects(A,B,A,reshaped);
  const book=finish(A,B,A,B,A);
  assert.equal(phaseOf(book,reshaped),-1);
  assert.equal(readPaint(book,reshaped),null);
});

test('paint exclusion uses exact pixels and half-open bounds, including adjacent scanlines',()=>{
  const book=finish(A,B,C,A,B,C,A);
  const outside=(x,y,width=1,height=1)=>outsidePaint(book,{x,y,width,height});
  // Pixel 2 is (2,0), 31 is (7,3), and 32 is (0,4).
  assert.equal(outside(2,0),false);
  assert.equal(outside(7,3),false);
  assert.equal(outside(0,4),false);
  assert.equal(outside(0,0,2,4),true);
  assert.equal(outside(1,1,6,4),true);
  assert.equal(outside(1,1,7,4),false);
  assert.equal(outside(0,0,8,6),false);
});
