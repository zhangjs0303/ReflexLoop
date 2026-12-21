'use strict';

// Observe an idle, host-authorized interaction epoch. A passive repaint
// must be one complete previously observed pattern. No wildcards or boxes.
// This file is also used verbatim by the offline browser inspector.
function paintBytes(data){return data instanceof Uint8Array||data instanceof Uint8ClampedArray;}
function createPaintProbe(base){
  const {width,height,pixels}=base,limit=Math.min(65536,Math.floor(width*height/8));
  if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<=0||height<=0||
    width>8192||height>8192||width*height>8388608||!paintBytes(pixels)||
    pixels.length!==width*height*3)throw Error('invalid-raster');
  const color=(data,i)=>(data[i]<<16)|(data[i+1]<<8)|data[i+2];
  const phases=[new Map()],points=new Set();
  const matches=(a,b)=>{
    if(a.size!==b.size)return false;
    for(const [i,c] of a)if(b.get(i)!==c)return false;
    return true;
  };
  let last=0,replay=0,done=false;
  function reject(){done=true;return {status:'reject'};}
  function finish(){
    done=true;
    const indices=Uint32Array.from(points).sort();
    const patterns=phases.map(diff=>Uint32Array.from(indices,i=>diff.get(i)??color(pixels,i)));
    return {status:'ready',book:{width,height,indices,patterns}};
  }
  function add(sample){
    if(done||width!==sample.width||height!==sample.height||
      !paintBytes(sample.pixels)||sample.pixels.length!==pixels.length)return reject();
    const q=sample.pixels,diff=new Map();
    for(let i=0;i<pixels.length;i+=3){
      if(pixels[i]===q[i]&&pixels[i+1]===q[i+1]&&pixels[i+2]===q[i+2])continue;
      points.add(i);
      if(points.size>limit)return reject();
      diff.set(i,color(q,i));
    }
    let id=phases.findIndex(d=>matches(d,diff));
    if(id===last)return {status:'sampling'};
    if(!replay){
      if(id<0){
        if(phases.length>=6)return reject();
        id=phases.length;phases.push(diff);
      }else if(id===0)replay=1;
      else return reject();
    }else{
      if(id!==replay%phases.length)return reject();
      if(id===0)return finish();
      replay++;
    }
    last=id;
    return {status:'sampling'};
  }
  return {add};
}

function phaseOf(book,frame){
  if(frame.width!==book.width||frame.height!==book.height||!paintBytes(frame.pixels)||
    frame.pixels.length!==book.width*book.height*3)return -1;
  const p=frame.pixels;
  phases:for(let k=0;k<book.patterns.length;k++){
    const pattern=book.patterns[k];
    for(let j=0;j<book.indices.length;j++){
      const i=book.indices[j];
      if(pattern[j]!==((p[i]<<16)|(p[i+1]<<8)|p[i+2]))continue phases;
    }
    return k;
  }
  return -1;
}
function readPaint(book,frame){
  const phase=phaseOf(book,frame);
  if(phase<0)return null;
  if(!phase)return {phase,frame};
  // Copy only after matching the entire joint state. Raw PNGs and the
  // actual frame are kept separate for the model and the last input guard.
  const pixels=frame.pixels.constructor.from(frame.pixels);
  for(let j=0;j<book.indices.length;j++){
    const i=book.indices[j],rgb=book.patterns[0][j];
    pixels[i]=rgb>>>16;pixels[i+1]=(rgb>>>8)&255;pixels[i+2]=rgb&255;
  }
  return {phase,frame:{width:frame.width,height:frame.height,pixels}};
}
function outsidePaint(book,r){
  for(const i of book.indices){
    const x=(i/3)%book.width,y=Math.floor(i/3/book.width);
    if(x>=r.x&&y>=r.y&&x<r.x+r.width&&y<r.y+r.height)return false;
  }
  return true;
}
if(typeof module==='object'&&module.exports)module.exports={createPaintProbe,phaseOf,readPaint,outsidePaint};
