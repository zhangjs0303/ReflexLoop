'use strict';
// Internal RGB planes and a complete inventory from the current grant.
// The only symmetry is a permutation of whole, equally sized controls.
// A key provides no authority to execute the remembered choice.
const {createHash}=require('node:crypto');
const {isProxy,isSharedArrayBuffer,isUint8Array}=require('node:util/types');
const hash=()=>createHash('sha256');
function need(ok){
  if(!ok)throw Object.assign(Error('invalid-variant-key'),{code:'invalid-variant-key'});
}
function field(object,key){
  need(object&&typeof object==='object'&&!isProxy(object));
  const d=Object.getOwnPropertyDescriptor(object,key);
  need(d&&Object.hasOwn(d,'value'));
  return d.value;
}
const typed=Object.getPrototypeOf(Uint8Array.prototype);
const get=(bytes,k)=>Object.getOwnPropertyDescriptor(typed,k).get.call(bytes);
function plane(view){
  const width=field(view,'width'),height=field(view,'height'),data=field(view,'pixels');
  need([width,height].every(n=>Number.isSafeInteger(n)&&n>0&&n<=8192));
  need(!isProxy(data)&&isUint8Array(data)&&Buffer.isBuffer(data));
  const store=get(data,'buffer'),length=get(data,'byteLength');
  need(!isSharedArrayBuffer(store)&&length===width*height*3);
  return {width,height,pixels:Buffer.from(store,get(data,'byteOffset'),length)};
}
function inventory(rows,w,h){
  need(!isProxy(rows)&&Array.isArray(rows)&&rows.length>=2&&rows.length<=128);
  const list=[],names=new Set();
  for(let i=0;i<rows.length;i++){
    const row=field(rows,i),text=field(row,'text'),x=field(row,'x'),y=field(row,'y');
    const width=field(row,'width'),height=field(row,'height');
    need(typeof text==='string'&&text.length>0&&text.length<=256&&text.trim()===text&&
      !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(text));
    const label=text.normalize('NFKC').replace(/\s+/gu,' ');
    need(!names.has(label));
    names.add(label);
    need([x,y,width,height].every(Number.isSafeInteger)&&x>=0&&y>=0&&width>=2&&height>=2&&
      x+width<=w&&y+height<=h);
    need(!list.some(a=>a.x<x+width&&a.y<y+height&&x<a.x+a.width&&y<a.y+a.height));
    list.push({x,y,width,height,text,ink:hash()});
  }
  return list.sort((a,b)=>a.x-b.x||a.y-b.y);
}
function variantKey(input){
  const context=field(input,'context');
  need(typeof context==='string'&&context.trim().length>0);
  const cue=plane(field(input,'cue')),{width,height,pixels}=plane(field(input,'current'));
  need(width*height+cue.width*cue.height<=4194304);
  const list=inventory(field(input,'rows'),width,height);
  // Left-to-right spans are disjoint. Hash every byte exactly once, in
  // either the fixed background or the owning control. No raster copy.
  const background=hash();
  let start=0;
  for(let y=0;y<height;y++)for(const box of list){
    if(y<box.y||y>=box.y+box.height)continue;
    const left=3*(y*width+box.x),right=left+3*box.width;
    if(start<left)background.update(pixels.subarray(start,left));
    box.ink.update(pixels.subarray(left,right));
    start=right;
  }
  if(start<pixels.length)background.update(pixels.subarray(start));
  const slots=list.map(b=>[b.x,b.y,b.width,b.height]);
  const images=new Set();
  const controls=list.map(b=>{
    const bitmap=b.ink.digest('hex'),id=JSON.stringify([b.width,b.height,bitmap]);
    need(!images.has(id));
    images.add(id);
    return [b.text,b.width,b.height,bitmap];
  }).sort(([a],[b])=>a<b?-1:a>b?1:0);
  return hash().update(JSON.stringify(['variant-v1',context,cue.width,cue.height,
    hash().update(cue.pixels).digest('hex'),width,height,slots,background.digest('hex'),controls])).digest('hex');
}
module.exports={variantKey};
