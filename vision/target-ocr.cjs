'use strict';

// Read-only bridge for one isolated, host-authorized reversible surface.
// The host supplies the complete control rectangles for this exact revision.
// OCR can label a rectangle, never grant one. It cannot prove that a label is
// correct, a control is enabled or an action is safe. The host still pins the
// screen, revalidates permission at input and checks the independent outcome.
const {isPromise,isProxy}=require('node:util/types');
const {rasterOf}=require('./highlight.cjs');
const unavailable=()=>Object.assign(Error('ocr-targets-unavailable'),{code:'ocr-targets-unavailable'});
const need=ok=>{if(!ok)throw unavailable();};
const fields=['x','y','width','height'];
const overlaps=(a,b)=>a.x<b.x+b.width&&b.x<a.x+a.width&&a.y<b.y+b.height&&b.y<a.y+a.height;
const contains=(a,b)=>a.x<=b.x&&a.y<=b.y&&b.x+b.width<=a.x+a.width&&b.y+b.height<=a.y+a.height;

function record(value,keys,optional=false){
  need(value&&typeof value==='object'&&!isProxy(value)&&Object.getPrototypeOf(value)===Object.prototype);
  const out=Object.create(null),names=Reflect.ownKeys(value);
  need(optional||names.length===keys.length);
  for(const name of names){
    need(keys.includes(name));
    const d=Object.getOwnPropertyDescriptor(value,name);
    need(d.enumerable&&Object.hasOwn(d,'value'));
    out[name]=d.value;
  }
  return out;
}
function list(value,limit,copy){
  need(!isProxy(value)&&Array.isArray(value)&&Object.getPrototypeOf(value)===Array.prototype&&
    value.length>0&&value.length<=limit&&Reflect.ownKeys(value).length===value.length+1);
  const result=[];
  for(let i=0;i<value.length;i++){
    const d=Object.getOwnPropertyDescriptor(value,i);
    need(d?.enumerable&&Object.hasOwn(d,'value'));
    result.push(copy(d.value));
  }
  return result;
}
function bounds(r,image,min){
  need(fields.every(k=>Number.isSafeInteger(r[k]))&&r.x>=0&&r.y>=0&&r.width>=min&&r.height>=min&&
    r.x+r.width<=image.width&&r.y+r.height<=image.height);
}
function grant(raw,image){
  const boxes=list(raw,128,item=>{
    const box=record(item,fields);
    bounds(box,image,2);
    return box;
  });
  for(let i=0;i<boxes.length;i++)for(let j=0;j<i;j++)need(!overlaps(boxes[i],boxes[j]));
  return boxes;
}
function visible(image,line){
  // Reject a hallucinated label on a flat background. Contrast alone does
  // not establish the identity of any character in the bounding box.
  const first=image.rgb(line.x,line.y);
  for(let y=line.y;y<line.y+line.height;y++)for(let x=line.x;x<line.x+line.width;x++)
    if(image.rgb(x,y).some((v,k)=>Math.abs(v-first[k])>=12))return true;
  return false;
}
function labels(raw,image,boxes,minConfidence){
  const scan=record(raw,['width','height','lines']);
  need(scan.width===image.width&&scan.height===image.height);
  const lines=list(scan.lines,256,item=>{
    const line=record(item,[...fields,'confidence','text']);
    bounds(line,image,1);
    need(Number.isFinite(line.confidence)&&line.confidence>=0&&line.confidence<=1&&
      typeof line.text==='string'&&line.text.length>0&&line.text.length<=256&&
      line.text.trim()===line.text&&!/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(line.text));
    return line;
  });
  const names=new Set(),map=new Map();
  for(const line of lines){
    // Disjoint headings or references may repeat a visible option. Ignore
    // them. Never guess, join fragments, trim text, or use a nearest row.
    const box=boxes.find(b=>overlaps(b,line));
    if(!box)continue;
    need(contains(box,line)&&!map.has(box)&&line.confidence>=minConfidence&&visible(image,line));
    const key=line.text.normalize('NFKC').replace(/\s+/gu,' ');
    need(!names.has(key));
    names.add(key);
    map.set(box,line.text);
  }
  need(map.size===boxes.length);
  return boxes.map(box=>({text:map.get(box),...box}));
}

// Accept data or native promises. Do not observe a getter named "then" on
// an arbitrary synchronous response. Plain records are copied before reuse.
async function receive(value,signal,copy){
  need(!isProxy(value));
  if(isPromise(value)){
    need(Object.getPrototypeOf(value)===Promise.prototype&&!Object.hasOwn(value,'then')&&
      !Object.hasOwn(value,'constructor'));
    if(signal){
      let cancel;
      const aborted=new Promise((_,reject)=>{
        cancel=()=>reject(unavailable());
        if(signal.aborted)cancel();
        else signal.addEventListener('abort',cancel,{once:true});
      });
      try{value=await Promise.race([value,aborted]);}
      finally{signal.removeEventListener('abort',cancel);}
    }else value=await value;
  }
  signal?.throwIfAborted();
  return copy(value);
}
function createOCRTargets(config){
  const {recognize,regions,minConfidence=.9}=record(config,['recognize','regions','minConfidence'],true);
  need([recognize,regions].every(callback=>typeof callback==='function'&&!isProxy(callback))&&
    Number.isFinite(minConfidence)&&minConfidence>=0&&minConfidence<=1);
  return async function readTargets(frame,options={}){
    try{
      const {signal}=record(options,['signal'],true);
      need(signal===undefined||(!isProxy(signal)&&signal instanceof AbortSignal));
      signal?.throwIfAborted();
      const {png,width,height,version}=record(frame,['png','width','height','version']);
      need(!isProxy(png)&&Buffer.isBuffer(png)&&png.length<=8388608&&
        ((Number.isSafeInteger(version)&&version>=0)||
        (typeof version==='string'&&version.trim()&&version.length<=1024&&!/[\p{Cs}]/u.test(version))));
      const pinned=Buffer.from(png),image=rasterOf(pinned);
      need(width===image.width&&height===image.height);
      const regionPNG=Buffer.from(pinned);
      const boxes=await receive(regions({png:regionPNG,width,height,version},{signal}),
        signal,value=>grant(value,image));
      signal?.throwIfAborted();
      need(pinned.equals(regionPNG)&&pinned.equals(png));
      const scanPNG=Buffer.from(pinned);
      const result=await receive(recognize(scanPNG,{signal}),signal,
        value=>labels(value,image,boxes,minConfidence));
      signal?.throwIfAborted();
      need(pinned.equals(scanPNG)&&pinned.equals(png));
      return result;
    }catch{throw unavailable();}
  };
}
module.exports={createOCRTargets};
