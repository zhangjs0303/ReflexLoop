'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {encodePlane}=require('../sdk.cjs');
const {proposeRectangles}=require('../rectangles.cjs');

// Integer RGB fixtures, no browser, fonts or platform rasterizer.
const box=(x,y,width,height)=>({x,y,width,height});
const a=box(9,8,42,24),b=box(65,8,44,24),c=box(12,48,92,27);
function draw(boxes,{width=120,height=90,paper=0xffffff,fill=0xd7d7d7,ink=0x151515,
    blank=-1,paint}={}){
  const pixels=Buffer.alloc(width*height*3);
  function pixel(x,y,rgb){
    assert(x>=0&&y>=0&&x<width&&y<height);
    pixels.writeUIntBE(rgb,3*(y*width+x),3);
  }
  function rect(r,rgb){
    for(let y=r.y;y<r.y+r.height;y++)
      for(let x=r.x;x<r.x+r.width;x++)pixel(x,y,rgb);
  }
  rect(box(0,0,width,height),paper);
  boxes.forEach((r,i)=>{
    rect(r,Array.isArray(fill)?fill[i]:fill);
    if(i===blank)return;
    // A small synthetic label made of two distinct strokes.
    const x=r.x+Math.floor(r.width/2)-2,y=r.y+Math.floor(r.height/2)-2;
    rect(box(x,y,1,4),ink);rect(box(x+2,y,2,3),ink);
  });
  paint?.({pixel,rect,fill,ink,paper});
  return encodePlane({width,height,pixels}).png;
}

test('geometry is read-only and sorted top-to-bottom then left-to-right, without labels or permissions',()=>{
  const png=draw([c,b,a]),copy=Buffer.from(png);
  const boxes=proposeRectangles(png);
  assert.deepEqual(boxes,[a,b,c]);
  assert(Object.isFrozen(boxes)&&boxes.every(Object.isFrozen));
  assert.throws(()=>{boxes[0].x++;},TypeError);
  assert.deepEqual(proposeRectangles(png),boxes);
  assert(png.equals(copy));
});

test('moved controls, mixed fill colors, dark themes and the original background as ink',()=>{
  const panels=[box(50,4,59,25),box(6,18,32,32),box(8,56,94,23)];
  for(const style of [
    {paper:0x0a0a0a,fill:[0x314986,0x383838,0x411f61],ink:0xffffff},
    {paper:0xc3c3c3,fill:[0xffffff,0xe3e3e3,0xe7e7e7],ink:0x050505},
    {paper:0xffffff,fill:[0x426195,0x20252b,0x38284e],ink:0xffffff}
  ]){
    const png=draw(panels,style);
    assert.deepEqual(proposeRectangles(png),panels);
  }
});

test('accepts small, large and re-aligned controls with interior antialiasing',()=>{
  const boxes=[box(1,1,8,8),box(1,10,8,8),box(10,1,308,93)];
  const png=draw(boxes,{width:319,height:95,paint({pixel}){pixel(161,45,0xd6d6d6);}});
  assert.deepEqual(proposeRectangles(png),[boxes[0],boxes[2],boxes[1]]);
});

test('empty background, too few or too many panels, unsupported bytes and damaged PNGs decline',()=>{
  const panels=Array.from({length:33},(_,i)=>box(2+14*(i%8),3+15*Math.floor(i/8),12,11));
  assert.deepEqual(proposeRectangles(draw(panels.slice(0,32))),panels.slice(0,32));
  const broken=draw([a,b]);broken[broken.length-5]^=1;
  for(const png of [undefined,null,'x',Buffer.alloc(44),Buffer.alloc(80),broken,
    draw([]),draw([a]),draw(panels)])
    assert.equal(proposeRectangles(png),null);
});

test('rejects the whole layout for any foreign pixel, outline, broken corner, clipping or blank panel',()=>{
  for(const paint of [
    ({pixel})=>pixel(0,0,0),
    ({pixel})=>pixel(119,44,0),
    ({pixel})=>pixel(50,89,0),
    ({pixel})=>pixel(118,84,0),
    ({pixel,paper})=>pixel(a.x,a.y,paper),
    ({pixel,paper})=>pixel(b.x+b.width-1,b.y+b.height-1,paper),
    ({pixel,ink})=>pixel(c.x+1,c.y+6,ink),
    ({rect,paper})=>rect(box(a.x+1,a.y+1,a.width-2,a.height-2),paper),
    ({rect,ink})=>rect(box(c.x+6,c.y+3,64,19),ink)
  ])assert.equal(proposeRectangles(draw([a,b,c],{paint})),null);
  for(const style of [{blank:2},{fill:0xfefefe},{ink:0xd6d6d6}])
    assert.equal(proposeRectangles(draw([a,b,c],style)),null);
  for(const edge of [box(0,40,20,21),box(100,40,20,21),box(13,0,18,17),box(13,70,18,20)])
    assert.equal(proposeRectangles(draw([a,b,edge])),null);
});

test('touching sides, touching corners, intersections, merged controls and disconnected text bands decline',()=>{
  for(const other of [
    box(51,8,50,24),box(9,32,42,13),box(51,32,26,11),box(50,18,40,21),
    box(28,22,42,23),box(51,10,55,15),box(30,8,42,24)
  ])assert.equal(proposeRectangles(draw([a,other,c])),null);
  for(const other of [box(12,11,4,4),box(22,10,4,3)]){
    const png=draw([a,b,c],{paint:({rect,ink})=>rect(other,ink)});
    assert.equal(proposeRectangles(png),null);
  }
  const nested=draw([a,b,c],{blank:2,paint({rect}){
    rect(box(44,55,24,13),0x202040);
    rect(box(52,59,5,5),0xffffff);
  }});
  assert.equal(proposeRectangles(nested),null);
});
