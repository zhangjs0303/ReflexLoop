'use strict';

// Learn two appearances from one independently verified reversible change.
// A and B name observed pixel patterns only. Their meaning, the complete
// control inventory and permission to act must come from outside this module.
const {isProxy,isSharedArrayBuffer,isUint8Array}=require('node:util/types');
const pad=2,MiB=1024*1024;
const need=(ok,code='invalid-switch-pixels')=>{if(!ok)throw Object.assign(Error(code),{code});};
const box=(x,y,width,height)=>({x,y,width,height});
const dimensions=(a,b)=>a.width===b.width&&a.height===b.height;
const same=(a,b)=>a.x===b.x&&a.y===b.y&&dimensions(a,b);
const overlaps=(a,b)=>a.x<b.x+b.width&&b.x<a.x+a.width&&a.y<b.y+b.height&&b.y<a.y+a.height;
const border=r=>box(r.x-pad,r.y-pad,r.width+2*pad,r.height+2*pad);
function field(obj,key){
  need(obj&&typeof obj==='object'&&!isProxy(obj));
  const d=Object.getOwnPropertyDescriptor(obj,key);
  need(d&&Object.hasOwn(d,'value'));
  return d.value;
}
const typed=Object.getPrototypeOf(Uint8Array.prototype);
const read=(bytes,key)=>Object.getOwnPropertyDescriptor(typed,key).get.call(bytes);
function plane(raw){
  const width=field(raw,'width'),height=field(raw,'height'),p=field(raw,'pixels');
  need(Number.isSafeInteger(width)&&width>=1&&width<=8192&&
    Number.isSafeInteger(height)&&height>=1&&height<=8192&&width*height<=8*MiB);
  need(!isProxy(p)&&isUint8Array(p)&&Buffer.isBuffer(p));
  const store=read(p,'buffer'),length=read(p,'byteLength');
  need(!isSharedArrayBuffer(store)&&length===width*height*3);
  // Strip overridden methods without copying a full decoded screenshot.
  return {width,height,pixels:Buffer.from(store,read(p,'byteOffset'),length)};
}
function distance(p,i,q,j){
  return Math.max(Math.abs(p[i]-q[j]),Math.abs(p[i+1]-q[j+1]),Math.abs(p[i+2]-q[j+2]));
}
function effect(a,b){
  const {width:w,height:h,pixels:p}=a,q=b.pixels;
  let left=w,top=h,right=-1,bottom=-1,count=0,strong=0;
  for(let y=0,i=0;y<h;y++)for(let x=0;x<w;x++,i+=3){
    if(p[i]===q[i]&&p[i+1]===q[i+1]&&p[i+2]===q[i+2])continue;
    if(distance(p,i,q,i)>=16)strong++;
    count++;left=Math.min(x,left);right=Math.max(x,right);top=Math.min(top,y);bottom=y;
  }
  const rect=box(left,top,right-left+1,bottom-top+1),area=rect.width*rect.height;
  need(left>=pad&&top>=pad&&right+pad<w&&bottom+pad<h&&rect.width>=4&&rect.height>=4&&
    area<=65536&&area*4<=w*h&&count>=12&&strong>=8&&count*4>=area,'unsupported-switch-effect');
  // An unchanged sentinel ring keeps flood fill within the local allocation.
  // A second changed component, however small, makes a joint update ambiguous.
  const stride=rect.width+2,mask=new Uint8Array(stride*(rect.height+2));
  let start;
  for(let y=0;y<rect.height;y++)for(let x=0;x<rect.width;x++){
    const i=3*((y+top)*w+x+left);
    if(distance(p,i,q,i)){
      start=(y+1)*stride+x+1;
      mask[start]=1;
    }
  }
  // Changes along the outline of a featureless solid shape can have
  // antialiased edges. Demand actual detail away from that outline.
  let first=-1,detailA=false,detailB=false;
  for(let y=1;y<rect.height-1;y++)for(let x=1;x<rect.width-1;x++){
    const j=(y+1)*stride+x+1;
    if(!(mask[j]&&mask[j-1]&&mask[j+1]&&mask[j-stride]&&mask[j+stride]))continue;
    const i=3*((y+top)*w+x+left);
    if(first<0)first=i;
    if(distance(p,i,p,first)>=24)detailA=true;
    if(distance(q,i,q,first)>=24)detailB=true;
  }
  need(detailA&&detailB,'flat-switch-pattern');
  const queue=new Uint32Array(count),steps=[1,-1,stride,-stride];
  queue[0]=start;mask[start]=0;
  let size=1;
  for(let k=0;k<size;k++)for(const d of steps){
    const j=queue[k]+d;
    if(mask[j]){mask[j]=0;queue[size++]=j;}
  }
  need(size===count,'disconnected-switch-effect');
  return Object.freeze(rect);
}
function pattern(image,origin,state){
  const r=border(origin),stride=3*r.width,pixels=Buffer.alloc(stride*r.height);
  for(let y=0;y<r.height;y++){
    const i=3*((r.y+y)*image.width+r.x);
    image.pixels.copy(pixels,y*stride,i,i+stride);
  }
  // Ignore the outermost contour when requiring internal visual detail.
  // A flat recoloured tile cannot supply this evidence from its border.
  let peak=0,edge=0,dy=0;
  for(let y=pad+1;y<r.height-pad-1;y++){
    for(let x=pad+2;x<r.width-pad-1;x++){
      const i=y*stride+3*x;
      const d=Math.max(distance(pixels,i,pixels,i-3),distance(pixels,i,pixels,i-stride));
      if(d>peak){peak=d;edge=x;dy=y;}
    }
  }
  need(peak>=24,'flat-switch-pattern');
  // The short search key only proposes locations. Always check every pixel
  // in the full padded patch, including the key row and all four margins.
  const span=Math.min(32,r.width),dx=Math.max(0,Math.min(r.width-span,edge-(span>>1)));
  const i=dy*stride+3*dx;
  return {state,pixels,dy,dx,key:pixels.subarray(i,i+3*span),height:r.height,stride};
}
function collect(image,origin,t,found,budget){
  const {width,height,pixels}=image;
  if(width*3<t.stride||height<t.height)return;
  for(let pos=pixels.indexOf(t.key);pos>=0;pos=pixels.indexOf(t.key,pos+1)){
    need(--budget.hits>=0,'switch-search-budget');
    if(pos%3)continue;
    const x=(pos/3)%width-t.dx,y=Math.floor(pos/3/width)-t.dy;
    if(x<0||y<0||3*x+t.stride>width*3||y+t.height>height)continue;
    let exact=true;
    for(let j=0;j<t.height;j++){
      const start=3*((y+j)*width+x);
      budget.bytes-=t.stride;
      need(budget.bytes>=0,'switch-search-budget');
      if(t.pixels.compare(pixels,start,start+t.stride,j*t.stride,(j+1)*t.stride)!==0){
        exact=false;break;
      }
    }
    if(!exact)continue;
    need(found.length<128,'switch-search-budget');
    const row=box(x+pad,y+pad,origin.width,origin.height),area=border(row);
    need(!found.some(prev=>overlaps(border(prev),area)),'overlapping-switch-patterns');
    found.push(Object.freeze({...row,state:t.state}));
  }
}
function compile(origin,patterns){
  function find(raw){
    const image=plane(raw),found=[],budget={hits:8192,bytes:64*MiB};
    for(const t of patterns)collect(image,origin,t,found,budget);
    return Object.freeze(found.sort((a,b)=>a.y-b.y||a.x-b.x));
  }
  function verify(before,after,rect){
    try{
      const a=plane(before),b=plane(after);
      const requested=box(...['x','y','width','height'].map(k=>field(rect,k)));
      const state=field(rect,'state');
      if(!dimensions(a,b)||!dimensions(requested,origin)||!['A','B'].includes(state))return false;
      // Recompute the exact full-screen change. Any altered channel elsewhere
      // invalidates the receipt, even if the expected next pattern is present.
      if(!same(effect(a,b),requested))return false;
      return find(a).some(r=>same(r,requested)&&r.state===state)&&
        find(b).some(r=>same(r,requested)&&r.state!==state);
    }catch{return false;}
  }
  return Object.freeze({origin,find,verify});
}
function learnPair(first,second,back){
  const a=plane(first),b=plane(second),c=plane(back);
  need(dimensions(a,b)&&dimensions(a,c)&&a.pixels.equals(c.pixels),'switch-not-restored');
  const origin=effect(a,b);
  const pair=compile(origin,[pattern(a,origin,'A'),pattern(b,origin,'B')]);
  pair.find(a);pair.find(b); // Refuse ambiguity or exhaustion during learning.
  return pair;
}
module.exports={learnPair};
Object.defineProperty(module.exports,'effect',{value:effect});
