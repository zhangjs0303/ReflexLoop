'use strict';

// Observation only. A unique copy of an old caption is not evidence that
// the application still offers the same action, or even that it is a button.
const {isProxy}=require('node:util/types');
const {rgbPlane}=require('./sdk.cjs');
const pad=4,MiB=1024*1024;
const box=(x,y,width,height)=>Object.freeze({x,y,width,height});
const overlaps=(a,b)=>a.x<b.x+b.width&&b.x<a.x+a.width&&a.y<b.y+b.height&&b.y<a.y+a.height;
const check=ok=>{if(!ok)throw Error('invalid-anchor-input');};
function field(obj,name){
  check(obj&&typeof obj==='object'&&!isProxy(obj));
  const d=Object.getOwnPropertyDescriptor(obj,name);
  check(d&&Object.hasOwn(d,'value'));
  return d.value;
}
function plane(png){
  check(!isProxy(png)&&Buffer.isBuffer(png)&&!(png.buffer instanceof SharedArrayBuffer));
  return rgbPlane(png);
}
function normalize(scan,image){
  check(field(scan,'width')===image.width&&field(scan,'height')===image.height);
  const lines=field(scan,'lines');
  check(!isProxy(lines)&&Array.isArray(lines)&&lines.length<=512);
  return Array.from({length:lines.length},(_,i)=>{
    const line=field(lines,i);
    const [x,y,w,h,text,p]=['x','y','width','height','text','confidence'].map(k=>field(line,k));
    check([x,y,w,h].every(Number.isSafeInteger)&&x>=0&&y>=0&&w>=1&&h>=1&&
      x+w<=image.width&&y+h<=image.height&&typeof text==='string'&&text.length<=2048);
    const name=text.normalize('NFKC').trim().replace(/\s+/gu,' ');
    const weak=!Number.isFinite(p)||p<.9||p>1||!name||/[\p{Cc}\p{Cf}\p{Cs}]/u.test(text);
    const clipped=x<pad||y<pad||x+w+pad>image.width||y+h+pad>image.height;
    return {name,weak,raw:box(x,y,w,h),before:clipped?null:box(x-pad,y-pad,w+2*pad,h+2*pad)};
  });
}
function color(image,x,y){
  const i=3*(y*image.width+x),p=image.pixels;
  return (p[i]<<16)|(p[i+1]<<8)|p[i+2];
}
const distance=(a,b)=>Math.max(Math.abs((a>>16)-(b>>16)),
  Math.abs(((a>>8)&255)-((b>>8)&255)),Math.abs((a&255)-(b&255)));

// An exact old word can also occur inside a new, longer phrase. Require
// plain margins on both sides extending beyond the stored four pixels.
// This only vetoes nearby ink. Distant qualifiers can still change meaning.
function isolated(image,b){
  const margin=Math.max(4,Math.min(64,Math.ceil((b.height-2*pad)/2)));
  const left=Math.max(0,b.x-margin),right=Math.min(image.width,b.x+b.width+margin);
  const paper=color(image,b.x,b.y);
  for(let y=b.y;y<b.y+b.height;y++){
    for(let x=left;x<b.x;x++)if(color(image,x,y)!==paper)return false;
    for(let x=b.x+b.width;x<right;x++)if(color(image,x,y)!==paper)return false;
  }
  return true;
}
function feature(image,b){
  const paper=color(image,b.x,b.y);
  let strong=0,variation=0,peak=0,pivot=0,dy=0;
  const first=color(image,b.x+pad,b.y+pad);
  for(let y=0;y<b.height;y++){
    let score=0,jump=0,edge=0,previous=paper;
    for(let x=0;x<b.width;x++){
      const c=color(image,b.x+x,b.y+y);
      if(x<pad||y<pad||x>=b.width-pad||y>=b.height-pad){
        if(c!==paper)return null;
      }else{
        if(distance(c,paper)>=48)strong++;
        variation=Math.max(variation,distance(c,first));
      }
      const d=distance(c,previous);
      if(d>jump){jump=d;edge=x;}
      score+=d;previous=c;
    }
    if(score>peak){peak=score;pivot=edge;dy=y;}
  }
  if(strong<4||variation<32||!isolated(image,b))return null;
  // Bound the search needle even for a very long line with a plain suffix.
  // This is only a filter. Every row, including this one, is rechecked.
  const length=Math.min(24,b.width),dx=Math.max(0,Math.min(b.width-length,pivot-12));
  const offset=3*((b.y+dy)*image.width+b.x+dx);
  return {dx,dy,needle:image.pixels.subarray(offset,offset+3*length)};
}
const exhausted=Symbol('budget'),multiple=Symbol('ambiguous');
function locate(source,b,pattern,image,remaining){
  const {width:w,height:h}=b,{pixels,width,height}=image;
  if(w>width||h>height)return null;
  remaining.scan-=pixels.length;
  if(remaining.scan<0)return exhausted;
  let result=null,from=0,hits=0;
  for(;;){
    const k=pixels.indexOf(pattern.needle,from);
    if(k<0)return result;
    if(++hits>2048||--remaining.hits<0)return exhausted;
    from=k+1;
    if(k%3)continue;
    const x=(k/3)%width-pattern.dx,y=Math.floor(k/3/width)-pattern.dy;
    if(x<0||x+w>width||y<0||y+h>height)continue;
    let exact=true;
    for(let j=0;j<h;j++){
      remaining.compare-=3*w;
      if(remaining.compare<0)return exhausted;
      const a=3*((b.y+j)*source.width+b.x),c=3*((y+j)*width+x);
      if(source.pixels.compare(pixels,c,c+3*w,a,a+3*w)!==0){exact=false;break;}
    }
    if(!exact)continue;
    // Count all copies, even ones close to other ink. Never prefer the
    // previous position, or a clean-looking match over a second copy.
    if(result)return multiple;
    result=box(x,y,w,h);
  }
}

function findTextAnchors(previousPNG,firstScan,currentPNG){
  const previous=plane(previousPNG),current=plane(currentPNG);
  const lines=normalize(firstScan,previous);
  const remaining={scan:128*MiB,compare:16*MiB,hits:8192,features:4*MiB};
  const rows=lines.map(({before,weak,name,raw},index)=>{
    const answer=(status,after=null)=>({index,status,before,after});
    if(!before||weak)return answer('weak');
    if(lines.some((l,i)=>i!==index&&(l.name===name||overlaps(l.raw,before)||
      (l.before&&overlaps(l.before,raw)))))return answer('ambiguous');
    const area=before.width*before.height;
    if(area>MiB||area>remaining.features||remaining.scan<0)return answer('budget');
    remaining.features-=area;
    const pattern=feature(previous,before);
    if(!pattern)return answer('weak');
    const old=locate(previous,before,pattern,previous,remaining);
    if(old===exhausted)return answer('budget');
    if(old===multiple)return answer('ambiguous');
    if(!old||old.x!==before.x||old.y!==before.y)return answer('weak');
    const after=locate(previous,before,pattern,current,remaining);
    if(after===exhausted)return answer('budget');
    if(after===multiple)return answer('ambiguous');
    if(!after)return answer('missing');
    if(!isolated(current,after))return answer('weak');
    return answer(after.x===before.x&&after.y===before.y?'fixed':'moved',after);
  });
  // Evaluate all overlaps before discarding any candidate in a chain.
  const conflict=rows.map((r,i)=>r.after&&rows.some((s,j)=>j!==i&&s.after&&overlaps(r.after,s.after)));
  return Object.freeze(rows.map((r,i)=>Object.freeze(conflict[i]?{...r,status:'ambiguous',after:null}:r)));
}
module.exports={findTextAnchors};
