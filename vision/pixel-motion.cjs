'use strict';

// Learn a movable visual object and its local effect, not a list of
// coordinates. Input is RGB only. No control labels, ROIs or page model.
// Shared with the self-contained browser inspector. Only byte storage,
// substring search and full-image comparison depend on the runtime.
const createHash=typeof module==='object'&&module.exports?require('node:crypto').createHash:null;
function equal(a,b){
  if(createHash)return a.equals(b);
  if(a.length!==b.length)return false;
  for(let i=0;i<a.length;i++)if(a[i]!==b[i])return false;
  return true;
}
function* rowOffsets(bytes,needle){
  if(!needle.length||needle.length>bytes.length)return;
  if(createHash){
    for(let pos=bytes.indexOf(needle);pos>=0;pos=bytes.indexOf(needle,pos+1))yield pos;
    return;
  }
  // KMP keeps the longest reusable prefix after each mismatch AND hit.
  // Scanning the browser raster once per row still finds overlapping copies.
  const prefix=new Uint32Array(needle.length);
  for(let i=1,k=0;i<needle.length;i++){
    while(k&&needle[k]!==needle[i])k=prefix[k-1];
    if(needle[k]===needle[i])k++;
    prefix[i]=k;
  }
  for(let i=0,k=0;i<bytes.length;i++){
    const b=bytes[i];
    while(k&&needle[k]!==b)k=prefix[k-1];
    if(needle[k]===b)k++;
    if(k===needle.length){
      yield i+1-k;
      k=prefix[k-1];
    }
  }
}
const sameSize=(a,b)=>a.width===b.width&&a.height===b.height;
const inside=(p,r)=>p.x>=r.x&&p.y>=r.y&&p.x<r.x+r.width&&p.y<r.y+r.height;
const fits=(a,r)=>r.x>=0&&r.y>=0&&r.x+r.width<=a.width&&r.y+r.height<=a.height;
const usable=(a,r)=>r&&fits(a,r)&&r.width>=3&&r.height>=3&&
  r.width*r.height<=Math.min(524288,a.width*a.height/4);
const move=(r,dx,dy)=>({...r,x:r.x+dx,y:r.y+dy});
const apart=(r,s)=>Math.abs(r.x-s.x)>=r.width||Math.abs(r.y-s.y)>=r.height;
const start=(a,x,y)=>3*(y*a.width+x);
function extent(a,b){
  if(!sameSize(a,b))return null;
  let x=a.width,y=a.height,right=-1,bottom=-1;
  const p=a.pixels,q=b.pixels;
  for(let j=0,i=0;j<a.height;j++)for(let k=0;k<a.width;k++,i+=3){
    if(p[i]===q[i]&&p[i+1]===q[i+1]&&p[i+2]===q[i+2])continue;
    if(k<x)x=k;
    if(k>right)right=k;
    if(j<y)y=j;
    bottom=j;
  }
  return right<0?null:{x,y,width:right-x+1,height:bottom-y+1};
}
function cut(a,r){
  const n=r.width*3,b=createHash?Buffer.alloc(n*r.height):new Uint8Array(n*r.height);
  for(let j=0;j<r.height;j++){
    const i=start(a,r.x,r.y+j);
    b.set(a.pixels.subarray(i,i+n),j*n);
  }
  return b;
}
// Native antialiasing can round a few edge pixels differently after an
// integer translation. This budget applies INSIDE the object only.
const allowance=r=>Math.min(4,Math.floor(r.width*r.height/512));
function equalAt(a,b,r,remaining=0){
  const n=r.width*3;
  for(let j=0;j<r.height;j++){
    const i=start(a,r.x,r.y+j);
    if(createHash&&b.compare(a.pixels,i,i+n,j*n,j*n+n)===0)continue;
    for(let k=0;k<n;k+=3){
      const p=i+k,q=j*n+k;
      const d=Math.max(Math.abs(a.pixels[p]-b[q]),Math.abs(a.pixels[p+1]-b[q+1]),
        Math.abs(a.pixels[p+2]-b[q+2]));
      if(d>1||(d&&--remaining<0))return false;
    }
  }
  return true;
}
// Replace the one visible tile by what the other observation actually
// exposed there. Include every other pixel, even a one-pixel cue change.
function scene(a,r,under){
  if(!createHash){
    const base=a.pixels.slice(),n=r.width*3;
    for(let j=0;j<r.height;j++)base.set(under.subarray(j*n,j*n+n),start(a,r.x,r.y+j));
    return base;
  }
  const hash=createHash('sha256'),n=r.width*3;
  let cursor=0;
  for(let j=0;j<r.height;j++){
    const i=start(a,r.x,r.y+j);
    hash.update(a.pixels.subarray(cursor,i)).update(under.subarray(j*n,j*n+n));
    cursor=i+n;
  }
  return hash.update(a.pixels.subarray(cursor)).digest('hex');
}
const sameScene=(u,v)=>createHash?u===v:equal(u,v);
// A match with <=k imperfect pixels must have an exact row among any k+1
// distinct rows. Search all those rows so a second, imperfect copy also
// blocks input. Reject excessive or low-information searches.
function locate(a,t,search){
  function exhausted(){
    if(search)search.incomplete=true;
    return null;
  }
  const {width,height,off}=t,n=width*3;
  const rows=[],budget=allowance(t);
  for(let j=0;j<height;j++){
    let s=0;
    for(let i=j*n+3;i<(j+1)*n;i++)s+=off[i]!==off[i-3]?1:0;
    if(s)rows.push([s,j]);
  }
  if(rows.length<=budget)return null;
  let hits=0,found=null;
  const checked=new Set();
  for(const [,row] of rows.sort((u,v)=>v[0]-u[0]).slice(0,budget+1)){
    const needle=off.subarray(row*n,row*n+n);
    for(const pos of rowOffsets(a.pixels,needle)){
      if(++hits>4096)return exhausted();
      const origin=pos-row*a.width*3;
      if(pos%3||checked.has(origin))continue;
      checked.add(origin);
      if(checked.size*off.length>128*1024*1024)return exhausted();
      const r={x:(pos/3)%a.width,y:Math.floor(pos/3/a.width)-row,width,height};
      if(!fits(a,r)||!equalAt(a,off,r,budget))continue;
      if(found)return null;
      found=r;
    }
  }
  return found;
}
function seed(before,after,click){
  const r=extent(before,after);
  if(!usable(before,r)||!inside(click,r))return null;
  const t={width:r.width,height:r.height,off:cut(before,r)};
  if(!locate(before,t))return null;
  return {before,click,r,...t,on:cut(after,r)};
}
function nearby(first,before,after,click){
  if(!sameSize(first.before,before)||!sameSize(before,after))return false;
  const r=locate(before,first);
  if(!r||!inside(click,r)||!equalAt(after,first.on,r,allowance(r)))return false;
  if(apart(first.r,r)){
    // The visible feedback can be narrower than the object carrying it.
    const d=extent(first.before,before);
    const dx=Math.abs(first.r.x-r.x),dy=Math.abs(first.r.y-r.y);
    if(!d||d.width<=2*dx||d.height<=2*dy||d.width*d.height>before.width*before.height/2)return false;
  }
  const e=extent(before,after);
  return !!e&&e.x===r.x&&e.y===r.y&&sameSize(e,r);
}
function separate(a,b,k){
  let changed=0;
  for(let i=0;i<a.length;i+=3){
    const d=Math.max(Math.abs(a[i]-b[i]),Math.abs(a[i+1]-b[i+1]),Math.abs(a[i+2]-b[i+2]));
    if(d>2||(d&&++changed>2*k))return true;
  }
  return false;
}
function infer(first,before,after,click){
  if(!sameSize(first.before,before)||!sameSize(before,after))return null;
  const hit=locate(before,first);
  if(!hit||!inside(click,hit)||!apart(first.r,hit)||!equalAt(after,first.on,hit,allowance(hit)))return null;
  // The changed part can be smaller than the moving object. For a
  // translation (dx,dy), the union of the two copies of its silhouette
  // is |dx| wider and |dy| taller. Include the feedback bounds as well.
  const delta=extent(first.before,before);
  if(!delta)return null;
  const dx=hit.x-first.r.x,dy=hit.y-first.r.y;
  const x=Math.min(first.r.x,delta.x+Math.max(0,-dx));
  const y=Math.min(first.r.y,delta.y+Math.max(0,-dy));
  const right=Math.max(first.r.x+first.width,delta.x+delta.width-Math.max(0,dx));
  const bottom=Math.max(first.r.y+first.height,delta.y+delta.height-Math.max(0,dy));
  const a={x,y,width:right-x,height:bottom-y},b=move(a,dx,dy);
  if(!usable(before,a)||!fits(before,b)||!apart(a,b))return null;
  const under=cut(before,a),off=cut(first.before,a);
  if(!equalAt(first.before,under,b)||!equalAt(before,off,b,allowance(b))||equal(under,off))return null;
  const key=scene(first.before,a,under);
  if(!sameScene(scene(before,b,under),key)||!sameScene(scene(after,b,under),key))return null;
  const on=cut(after,b);
  // The "selected" and "unselected" tolerance sets must be disjoint.
  if(!separate(off,on,allowance(a)))return null;
  // Second receipt must also leave the inferred margins untouched.
  const inner=move(first.r,-x,-y);
  const effect=extent({pixels:cut(before,b),...a},{pixels:on,...a});
  if(!effect||effect.x!==inner.x||effect.y!==inner.y||!sameSize(effect,inner))return null;
  const model={width:a.width,height:a.height,off,on,under,key,inner,
    screen:{width:before.width,height:before.height},
    offset:{x:first.click.x-x,y:first.click.y-y},positions:[a,b]};
  if(!predict(model,first.before)||!predict(model,before))return null;
  return model;
}
function uniqueTarget(model,before,search=undefined){
  if(!sameSize(model.screen,before))return null;
  const r=locate(before,model,search);
  if(!r)return null;
  // A near copy can be outside the tolerance of the first template
  // and yet indistinguishable from the current rendering.
  if(!equalAt(before,model.off,r)&&!locate(before,{...r,off:cut(before,r)},search))return null;
  return r;
}
function predict(model,before){
  return matchScenes([model],before).hits[0]?.guess??null;
}
// An identical movable palette needs only one localization, even if it
// carries different actions in many scenes. Compare every context key;
// never let a high-frequency hit suppress a second compatible explanation.
function matchScenes(models,before){
  const hits=[],groups=[],search={};
  let searches=0,comparisons=0;
  for(let index=0;index<models.length;index++){
    const model=models[index];
    if(!sameSize(model.screen,before))continue;
    let group=groups.find(g=>sameSize(g.model,model)&&equal(g.model.off,model.off));
    if(!group){
      searches++;
      const r=uniqueTarget(model,before,search);
      // An unchecked rival cannot establish uniqueness for an earlier hit.
      if(search.incomplete)return {hits:[],searches,comparisons,incomplete:true};
      group={model,r,backgrounds:[]};
      groups.push(group);
    }
    const {r,backgrounds}=group;
    if(!r)continue;
    let base=backgrounds.find(b=>equal(b.under,model.under));
    if(!base){
      comparisons++;
      base={under:model.under,key:scene(before,r,model.under)};
      backgrounds.push(base);
    }
    if(!sameScene(base.key,model.key))continue;
    hits.push({index,guess:{r,action:{op:'click',x:r.x+model.offset.x,y:r.y+model.offset.y}}});
  }
  return {hits,searches,comparisons};
}
function confirms(model,guess,action,after){
  return !!guess&&sameSize(model.screen,after)&&inside(action,move(model.inner,guess.r.x,guess.r.y))&&
    equalAt(after,model.on,guess.r,allowance(guess.r))&&sameScene(scene(after,guess.r,model.under),model.key);
}
if(createHash)module.exports={seed,infer,predict,confirms,nearby,uniqueTarget,matchScenes,extent,cut};
