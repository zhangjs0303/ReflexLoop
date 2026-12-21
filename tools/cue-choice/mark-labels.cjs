'use strict';
// Some OCR engines include an adjacent square as a glyph. A second,
// local-only read may remove one *repeated*, dense edge component from
// weak lines. Its result is never used without checking the original PNG.
const {snapshot}=require('./switch-map.cjs');
const {encodePlane}=require('./sdk.cjs');
const {findRowPatterns}=require('./row-patterns.cjs');
const median=a=>a.sort((x,y)=>x-y)[a.length>>1];
function split(image,line){
  const {x,y,width:w,height:h}=line,{width,height,pixels:p}=image;
  if(h<12||h>180||w<2*h||w>9*h||line.confidence>=.9)return;
  const pad=Math.ceil(.18*h);
  if(x<=pad||x+w+pad>=width||y<=pad||y+h+pad>=height)return;
  const samples=[[],[],[]];
  for(const v of [y-pad,y+h+pad])for(let i=1;i<16;i++){
    const j=3*(v*width+x+Math.floor(w*i/16));
    for(let c=0;c<3;c++)samples[c].push(p[j+c]);
  }
  const bg=samples.map(median);
  if(samples.some((a,c)=>a.filter(v=>Math.abs(v-bg[c])>16).length>4))return;
  const runs=[];
  for(let u=x-pad;u<x+w+pad;u++){
    let count=0,first=height,last=0;
    for(let v=y-pad;v<y+h+pad;v++){
      const j=3*(v*width+u);
      if(Math.max(Math.abs(p[j]-bg[0]),Math.abs(p[j+1]-bg[1]),Math.abs(p[j+2]-bg[2]))<32)continue;
      count++;first=Math.min(first,v);last=v;
    }
    if(!count)continue;
    if(!runs.length||runs.at(-1).end+1!==u)runs.push({x:u,y:first,end:u,bottom:last,count:0});
    const r=runs.at(-1);
    r.end=u;r.y=Math.min(first,r.y);r.bottom=Math.max(last,r.bottom);r.count+=count;
  }
  if(runs.length<2)return;
  const options=[];
  for(const left of [true,false]){
    const r=left?runs[0]:runs.at(-1),gap=left?runs[1].x-r.end-1:r.x-runs.at(-2).end-1;
    const rw=r.end-r.x+1,rh=r.bottom-r.y+1;
    if(gap<.17*h||rw<.68*h||rw>1.3*h||rh<.68*h||rh>1.3*h||
      rw<.8*rh||rw>1.25*rh||r.count<.68*rw*rh||
      r.x<=x-pad||r.end>=x+w+pad-1||r.y<=y-pad||r.bottom>=y+h+pad-1)continue;
    options.push({x:r.x,y:r.y,width:rw,height:rh,bg,left});
  }
  return options.length===1?options[0]:null;
}
const near=(a,b)=>['x','y','width','height'].every(k=>Math.abs(a[k]-b[k])<=2);
async function readMarks(png,scan,ocr){
  // findRowPatterns also validates the complete OCR input.
  const direct=findRowPatterns(png,scan);
  if(direct.length||!ocr||scan.lines.length>128)return direct;
  const image=snapshot(png);
  const parts=scan.lines.map(l=>split(image,l)).filter(Boolean);
  const group=parts.filter(a=>parts.filter(b=>b.left===a.left&&Math.abs(a.x-b.x)<=2&&
    Math.abs(a.width-b.width)<=2&&Math.abs(a.height-b.height)<=2).length>=3);
  if(group.length<3||group.length>16)return [];
  // A single caption may already have been separated. Extend only a
  // corroborated column to an adjacent caption; require the actual dense
  // shape in the original pixels, never erase a predicted box blindly.
  const anchor=group[0];
  for(const l of scan.lines){
    const middle=l.y+l.height/2;
    if(group.some(g=>Math.abs(g.y+g.height/2-middle)<g.height))continue;
    const gap=anchor.left?l.x-anchor.x-anchor.width:anchor.x-l.x-l.width;
    if(gap<0||gap>anchor.width||l.height>anchor.height*1.3||l.height<anchor.height*.5)continue;
    const x=anchor.left?anchor.x:l.x;
    const end=anchor.left?l.x+l.width:anchor.x+anchor.width;
    const r=split(image,{x,width:end-x,y:Math.round(middle-anchor.height/2),
      height:anchor.height,confidence:0});
    if(r&&r.left===anchor.left&&Math.abs(r.x-anchor.x)<=2&&
      Math.abs(r.width-anchor.width)<=2&&Math.abs(r.height-anchor.height)<=2)group.push(r);
  }
  if(group.length>16)return [];
  for(const r of group){
    const color=r.bg[0]*65536+r.bg[1]*256+r.bg[2];
    for(let y=r.y-1;y<=r.y+r.height;y++)for(let x=r.x-1;x<=r.x+r.width;x++)
      image.pixels.writeUIntBE(color,3*(y*image.width+x),3);
  }
  const normalized=encodePlane(image).png;
  if(normalized.length>8388608)return [];
  const reread=await ocr(normalized);
  const result=findRowPatterns(png,reread);
  if(group.length!==result.length||!group.every(g=>result.filter(row=>
    (row.side==='left')===g.left&&near(row.compact,g)).length===1))return [];
  return result;
}
module.exports={readMarks};
