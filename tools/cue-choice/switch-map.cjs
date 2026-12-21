'use strict';
// Observation only. A and B are appearances, with no inherent meaning.
// No renderer, task vocabulary, click strategy or state colour is assumed.
const {createHash}=require('node:crypto');
const {isProxy}=require('node:util/types');
const {rgbPlane,encodePlane}=require('./sdk.cjs');
const {learnPair}=require('./switch-pixels.cjs');
const fail=code=>Object.assign(Error(code),{code});
const need=(ok,code='invalid-switch-frame')=>{if(!ok)throw fail(code);};
const digest=parts=>{
  const hash=createHash('sha256');
  for(const x of parts)hash.update(x);
  return hash.digest('hex');
};
function snapshot(png){
  need(!isProxy(png)&&Buffer.isBuffer(png)&&!(png.buffer instanceof SharedArrayBuffer)&&
    png.length>=45&&png.length<=8388608);
  const image=rgbPlane(png);
  need(image.width*image.height<=4194304);
  return image;
}
function textKey(s){
  need(typeof s==='string'&&s.length>0&&s.length<=256&&s.trim()===s&&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(s),'invalid-switch-label');
  return s.normalize('NFKC').replace(/\s+/gu,' ');
}
const same=(a,b)=>a.x===b.x&&a.y===b.y&&a.width===b.width&&a.height===b.height;
const overlaps=(a,b)=>a.x<b.x+b.width&&a.y<b.y+b.height&&b.x<a.x+a.width&&b.y<a.y+a.height;
const cy=b=>b.y+b.height/2;
const pixel=(f,x,y)=>f.pixels.readUIntBE(3*(y*f.width+x),3);
const rect=({x,y,width,height})=>Object.freeze({x,y,width,height});
function enlarge(b,k,w,h){
  const x=b.x-k,y=b.y-k,width=b.width+2*k,height=b.height+2*k;
  need(x>=0&&y>=0&&x+width<=w&&y+height<=h,'clipped-switch-panel');
  return rect({x,y,width,height});
}
function lineOf(l,w,h){
  need(l&&typeof l==='object'&&!isProxy(l),'bad-switch-ocr');
  const {text,x,y,width,height,confidence}=l;
  const name=textKey(text);
  need(Number.isFinite(confidence)&&confidence>=.9&&confidence<=1,'weak-switch-ocr');
  need([x,y,width,height].every(Number.isSafeInteger)&&x>=0&&y>=0&&width>=4&&height>=4&&
    x+width<=w&&y+height<=h,'bad-switch-ocr');
  return {text,name,confidence,x,y,width,height};
}
// Require a compact flat panel with no extra visual words, separators or
// uncovered indicators. Ink outside every caption and control is a veto.
function inventory(frame,boxes,scan){
  const {width:w,height:h}=frame,code='unknown-switch-panel';
  need(scan?.width===w&&scan.height===h&&Array.isArray(scan.lines)&&!isProxy(scan.lines)&&
    scan.lines.length===boxes.length,'switch-count-mismatch');
  const lines=Array.from(scan.lines,l=>lineOf(l,w,h)).sort((a,b)=>cy(a)-cy(b));
  need(new Set(lines.map(l=>l.name)).size===lines.length,'duplicate-switch-label');
  const all=[],paper=pixel(frame,0,0);
  const seen=new Uint8Array(w*h);
  function reserve(b){
    need(!all.some(p=>overlaps(p,b)),code);all.push(b);
    let ink=0;
    for(let y=b.y;y<b.y+b.height;y++){
      for(let x=b.x;x<b.x+b.width;x++){
        if(pixel(frame,x,y)!==paper){
          need(x>b.x&&y>b.y&&x<b.x+b.width-1&&y<b.y+b.height-1,code);
          ink++;
        }
        seen[y*w+x]=1;
      }
    }
    need(ink>=8,code);
  }
  let side;
  const rows=lines.map((line,i)=>{
    const aligned=boxes.filter(b=>Math.abs(cy(b)-cy(line))<=Math.min(b.height,line.height)*.45);
    const box=boxes[i];
    need(aligned.length===1&&aligned[0]===box,'unaligned-switch-row');
    if(i)need(lines[i-1].y+lines[i-1].height<line.y&&
      boxes[i-1].y+boxes[i-1].height<box.y,'unaligned-switch-row');
    const left=line.x+line.width<box.x;
    need((left||box.x+box.width<line.x)&&(!i||side===left),'unaligned-switch-row');
    side=left;
    reserve(enlarge(box,2,w,h));
    reserve(enlarge(line,Math.max(4,Math.min(12,Math.ceil(line.height/5))),w,h));
    return Object.freeze({text:line.text,confidence:line.confidence,label:rect(line)});
  });
  for(let i=0;i<seen.length;i++){
    if(!seen[i])need(frame.pixels.readUIntBE(3*i,3)===paper,code);
  }
  return Object.freeze({rows:Object.freeze(rows),side,paper});
}
function maskedKey(image,boxes){
  // Cache ONLY associations between labels and geometry. Never reuse a
  // previous state. find() validates both templates again on every call.
  const b=Buffer.from(image.pixels);
  for(const r of boxes){
    for(let j=0;j<r.height;j++){
      const i=3*((r.y+j)*image.width+r.x);
      b.fill(0,i,i+3*r.width);
    }
  }
  return digest([JSON.stringify([image.width,image.height,boxes.map(rect)]),b]);
}
async function learnSwitchMap({before,changed,restored,recognize,signal,guard}){
  need(typeof recognize==='function'&&!isProxy(recognize),'bad-switch-ocr');
  signal?.throwIfAborted();
  const a=snapshot(before),b=snapshot(changed),back=snapshot(restored);
  const width=a.width,height=a.height;
  const pair=learnPair(a,b,back);
  const origin=rect(pair.origin),cache=new Map(),evidence=new WeakMap();
  let requests=0,hits=0,busy=false,closed=false,initial;
  const reference=pixel(a,0,0);
  async function readFrame(frame,signal,currentGuard){
    need(!closed&&!busy,'switch-reader-unavailable');
    busy=true;
    try{
      signal?.throwIfAborted();
      need(frame.width===width&&frame.height===height&&pixel(frame,0,0)===reference,
        'unknown-switch-panel');
      const boxes=pair.find(frame);
      need(boxes.length>=2&&boxes.length<=16,'switch-count-mismatch');
      const key=maskedKey(frame,boxes);
      let data=cache.get(key),used=!!data;
      if(!data){
        const clean=encodePlane(frame).png;
        need(clean.length<=8388608);
        const stamp=digest([clean]);
        currentGuard?.();signal?.throwIfAborted();
        requests++;
        const scan=await recognize(clean,{signal});
        signal?.throwIfAborted();
        need(!closed&&stamp===digest([clean]),'switch-reader-unavailable');
        data=inventory(frame,boxes,scan);
        need(!initial||initial.side===data.side,'switch-side-changed');
        cache.set(key,data);
        if(cache.size>4)cache.delete(cache.keys().next().value);
      }else hits++;
      const stamp=digest([frame.pixels]);
      const rows=data.rows.map((line,i)=>{
        const row=Object.freeze({...line,...rect(boxes[i]),state:boxes[i].state});
        evidence.set(row,stamp);
        return row;
      });
      return Object.freeze({used,side:data.side,rows:Object.freeze(rows)});
    }finally{busy=false;}
  }
  initial=await readFrame(a,signal,guard);
  const sample=initial.rows.filter(row=>same(origin,row)&&row.state==='A');
  need(sample.length===1&&pair.verify(a,b,sample[0])&&pair.verify(b,back,{...sample[0],state:'B'}),
    'invalid-switch-demonstration');
  // Keep the two small templates, fingerprinted layouts and OCR records.
  // Do not retain full source pictures via an outer closure.
  a.pixels.fill(0);b.pixels.fill(0);back.pixels.fill(0);
  function read(png,{signal,guard}={}){
    return readFrame(snapshot(png),signal,guard);
  }
  function verify(first,last,row){
    need(!closed,'switch-reader-unavailable');
    const prior=snapshot(first);
    return prior.width===width&&prior.height===height&&evidence.get(row)===digest([prior.pixels])&&
      pair.verify(prior,snapshot(last),row);
  }
  return Object.freeze({read,verify,initial,origin:sample[0],width,height,
    stats:()=>Object.freeze({requests,hits,layouts:cache.size}),
    close(){closed=true;cache.clear();}});
}
module.exports={learnSwitchMap,textKey};
Object.defineProperties(module.exports,{inventory:{value:inventory},snapshot:{value:snapshot}});
