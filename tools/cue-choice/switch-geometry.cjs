'use strict';

// Read-only proposals from a flat, tightly cropped list. No control colours,
// captions, slot positions or prior screenshots. A candidate still needs a
// current host grant. Neither the knob side nor its colour denotes ON.
const {isProxy}=require('node:util/types');
const {snapshot,inventory,textKey}=require('./switch-map.cjs');
const sides=new WeakMap();
const need=(ok,code='ambiguous-switch-shape')=>{
  if(!ok)throw Object.assign(Error(code),{code});
};
const valid=ok=>need(ok,'bad-switch-ocr');
function fields(raw,keys){
  valid(raw&&!isProxy(raw)&&Object.getPrototypeOf(raw)===Object.prototype);
  const out={};
  for(const name of keys){
    const d=Object.getOwnPropertyDescriptor(raw,name);
    valid(d?.enumerable&&Object.hasOwn(d,'value'));
    out[name]=d.value;
  }
  return out;
}
function copyScan(scan,w,h){
  const {width,height,lines}=fields(scan,['width','height','lines']);
  valid(width===w&&height===h&&!isProxy(lines)&&Array.isArray(lines));
  const count=lines.length;
  need(count>=2&&count<=16,'switch-count-mismatch');
  const seen=new Set(),items=[];
  for(let i=0;i<count;i++){
    const d=Object.getOwnPropertyDescriptor(lines,i);
    valid(d?.enumerable&&Object.hasOwn(d,'value'));
    const l=fields(d.value,['text','confidence','x','y','width','height']);
    const name=textKey(l.text);
    need(!seen.has(name),'duplicate-switch-label');
    seen.add(name);
    need(Number.isFinite(l.confidence)&&l.confidence>=.9&&l.confidence<=1,'weak-switch-ocr');
    valid([l.x,l.y,l.width,l.height].every(Number.isSafeInteger)&&l.x>0&&l.y>0&&
      l.width>=4&&l.height>=4&&l.x+l.width<w&&l.y+l.height<h);
    items.push(l);
  }
  items.sort((a,b)=>a.y-b.y);
  for(let i=1;i<count;i++)valid(items[i-1].y+items[i-1].height<items[i].y);
  return {width,height,lines:items};
}
const distance=(a,b)=>Math.max(Math.abs((a>>>16)-(b>>>16)),
  Math.abs((a>>>8&255)-(b>>>8&255)),Math.abs((a&255)-(b&255)));
function blends(c,a,b){
  let largest=0,fraction=0;
  for(const n of [0,8,16]){
    const start=a>>>n&255,delta=(b>>>n&255)-start;
    if(Math.abs(delta)>largest){
      largest=Math.abs(delta);
      fraction=((c>>>n&255)-start)/delta;
    }
  }
  if(fraction<-.02||fraction>1.02)return false;
  for(const n of [0,8,16]){
    const start=a>>>n&255,delta=(b>>>n&255)-start;
    if(Math.abs(start+delta*fraction-(c>>>n&255))>2)return false;
  }
  return true;
}
// A filled track and its thumb must each have one solid span on every
// occupied scan line. Adjacent spans must intersect (4-connectivity).
function spans(){
  const rows=[];
  let x=Infinity,y=Infinity,right=-1,bottom=-1;
  function add(u,v){
    if(v!==bottom){
      need(bottom<0||v===bottom+1);
      rows.push([u,u]);
    }else{
      const last=rows.at(-1);
      need(u===last[1]+1);
      last[1]=u;
    }
    x=Math.min(x,u);right=Math.max(right,u);y=Math.min(y,v);bottom=v;
  }
  function finish(){
    const width=right-x+1,height=bottom-y+1;
    need(width>=4&&height>=4&&width*height<=65536);
    const cols=Array.from({length:width},()=>[Infinity,-1]);
    let prev;
    for(let j=0;j<height;j++){
      const r=rows[j];
      if(prev)need(r[0]<=prev[1]&&prev[0]<=r[1]);
      prev=r;
      for(let i=r[0];i<=r[1];i++){
        const c=cols[i-x];
        need(c[1]<0||c[1]===y+j-1);
        c[0]=Math.min(c[0],y+j);c[1]=y+j;
      }
    }
    function center(shape,axis){
      for(let i=0;i<shape.length;i++){
        const [l,r]=shape[i],mirror=shape[shape.length-1-i];
        need(Math.abs(l+r-axis)<=2&&Math.abs(l-mirror[0])<=1&&Math.abs(r-mirror[1])<=1);
      }
    }
    center(rows,x+right);center(cols,y+bottom);
    return {x,y,width,height,rows,margin(u,v){
      const r=rows[v-y],c=cols[u-x];
      return Math.min(u-r[0],r[1]-u,v-c[0],c[1]-v);
    }};
  }
  return {add,finish};
}
function inspect(shape,pixel,paper){
  const {x,y,width,height,rows}=shape;
  need(height>=8&&width>height&&width<=height*5);
  const rail=pixel(x+(width>>1),y+(height>>1));
  need(distance(rail,paper)>=16);
  const detail=spans();
  for(let j=0;j<height;j++){
    for(let u=rows[j][0];u<=rows[j][1];u++){
      const v=y+j,c=pixel(u,v);
      if(c===rail)continue;
      if(shape.margin(u,v)<2){
        // Only the antialiased boundary may blend the track into the paper.
        need(blends(c,paper,rail));
      }else detail.add(u,v);
    }
  }
  const knob=detail.finish();
  need(knob.width<=knob.height*1.5&&knob.height<=knob.width*1.5&&knob.height*3>=height&&
    Math.abs(2*(knob.y-y)+knob.height-height)<=2&&
    (knob.x+knob.width<=x+width/2||knob.x>=x+width/2));
  const fill=pixel(knob.x+(knob.width>>1),knob.y+(knob.height>>1));
  need(distance(rail,fill)>=24);
  for(let j=0;j<knob.height;j++){
    const r=knob.rows[j];
    for(let u=r[0];u<=r[1];u++){
      const v=knob.y+j;
      if(knob.margin(u,v)>=2)need(pixel(u,v)===fill);
      else need(blends(pixel(u,v),rail,fill));
    }
  }
  return knob;
}
function matches(a,b){
  return a.width===b.width&&a.height===b.height&&a.rows.every(([l,r],i)=>
    Math.abs(l-a.x-b.rows[i][0]+b.x)<=1&&Math.abs(r-a.x-b.rows[i][1]+b.x)<=1);
}
function discoverSwitches(png,scan){
  const image=snapshot(png),{width:w,height:h,pixels}=image;
  const captions=copyScan(scan,w,h);
  const pixel=(x,y)=>pixels.readUIntBE(3*(y*w+x),3),paper=pixel(0,0);
  const boxes=[],positions=[];
  let shape,last=-1,line=0,first,thumb;
  function finish(){
    const current=shape.finish(),mark=inspect(current,pixel,paper);
    if(first)need(matches(first,current)&&matches(thumb,mark),'inconsistent-switch-geometry');
    else {first=current;thumb=mark;}
    const {x,y,width,height}=current;
    boxes.push({x,y,width,height});
    positions.push(mark.x+mark.width/2<x+width/2?'left':'right');
  }
  for(let y=0;y<h;y++){
    if(line<captions.lines.length&&y>=captions.lines[line].y+captions.lines[line].height)line++;
    const l=captions.lines[line];
    for(let x=0;x<w;x++){
      if(l&&y>=l.y&&l.x<=x&&x<l.x+l.width)continue;
      if(pixel(x,y)===paper)continue;
      if(!shape||y>last+1){
        if(shape)finish();
        need(boxes.length<captions.lines.length,'switch-count-mismatch');
        shape=spans();
      }
      shape.add(x,y);last=y;
    }
  }
  if(shape)finish();
  const checked=inventory(image,boxes,captions);
  return Object.freeze(checked.rows.map(({text},i)=>{
    const row=Object.freeze({text,...boxes[i]});
    sides.set(row,positions[i]);
    return row;
  }));
}
module.exports={discoverSwitches,sideOf:row=>sides.get(row)};
