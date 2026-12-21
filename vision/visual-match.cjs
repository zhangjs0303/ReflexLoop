'use strict';

// Learn from ordinary screenshots of a reversible list. No text decoder,
// control tree, target vocabulary, screen coordinates or learned weights.
const {createHash}=require('node:crypto');
const hash=b=>createHash('sha256').update(b).digest('hex');
const at=(f,x,y)=>(y*f.width+x)*3;
const inside=(p,b)=>p.x>=b.x&&p.x<b.x+b.width&&p.y>=b.y&&p.y<b.y+b.height;
const same=(a,b)=>a&&b&&a.x===b.x&&a.y===b.y&&a.width===b.width&&a.height===b.height;
const center=r=>({op:'click',x:r.x+(r.width>>1),y:r.y+(r.height>>1)});
const channel=(v,i)=>v>>(8*i)&255;
const diff=(a,b)=>Math.max(...[0,1,2].map(i=>Math.abs(channel(a,i)-channel(b,i))));
function runs(bits,gap=0){
  const ranges=[];
  for(let i=0;i<bits.length;i++)if(bits[i]){
    const prev=ranges.at(-1);
    if(!prev||i-prev[1]>gap)ranges.push([i,i+1]);
    else prev[1]=i+1;
  }
  return ranges;
}
// Estimate the local paper colour separately on every scan line. Small
// separators stay in the guarded background even if they are not glyphs.
function marks(f){
  const {width:w,height:h,pixels:b}=f;
  if(w*h>4194304)return;
  const ink=new Uint8Array(w*h),lines=new Uint8Array(h);
  for(let y=0;y<h;y++){
    let high=0,base;
    const colors=new Map();
    for(let x=0;x<w;x+=Math.max(1,w>>8)){
      const c=b.readUIntBE(at(f,x,y),3),n=(colors.get(c)||0)+1;
      colors.set(c,n);
      if(n>high){base=c;high=n;}
    }
    const red=base>>16,green=(base>>8)&255,blue=base&255;
    let count=0;
    for(let x=0,i=at(f,0,y);x<w;x++,i+=3){
      const d=Math.max(Math.abs(b[i]-red),Math.abs(b[i+1]-green),Math.abs(b[i+2]-blue));
      if(d>=64){ink[y*w+x]=d;count++;}
    }
    if(count>=2)lines[y]=1;
  }
  const tokens=[];
  for(const [top,bottom] of runs(lines,1)){
    const height=bottom-top;
    if(height<4||height>192)continue;
    const cols=new Uint8Array(w);
    for(let y=top;y<bottom;y++)for(let x=0;x<w;x++)if(ink[y*w+x])cols[x]=1;
    for(const [start,end] of runs(cols,Math.min(12,height>>1))){
      let x=end,right=start,y=bottom,low=top,peak=0;
      for(let j=top;j<bottom;j++)for(let i=start;i<end;i++){
        const d=ink[j*w+i];
        if(!d)continue;
        x=Math.min(x,i);right=Math.max(right,i+1);y=Math.min(y,j);low=Math.max(low,j+1);
        peak=Math.max(peak,d);
      }
      if(right-x<4||low-y<4||right-x>1536)continue;
      if(tokens.length>=96)return;
      const box={x,y,width:right-x,height:low-y},v=vector(box,w,ink,peak);
      if(v)tokens.push({...box,v});
    }
  }
  return tokens;
}
// Area-pool foreground contrast into a small common grid. Retain aspect
// and size gates as well as the score: a solid mark has no usable detail.
function vector(r,w,ink,peak){
  const W=64,H=20,a=new Float32Array(W*H);
  for(let y=0;y<r.height;y++)for(let x=0;x<r.width;x++){
    const d=ink[(r.y+y)*w+r.x+x]/peak;
    if(!d)continue;
    const l=x*W/r.width,u=(x+1)*W/r.width,t=y*H/r.height,b=(y+1)*H/r.height;
    for(let j=Math.floor(t);j<b;j++)for(let i=Math.floor(l);i<u;i++)
      a[j*W+i]+=d*(Math.min(i+1,u)-Math.max(i,l))*(Math.min(j+1,b)-Math.max(j,t));
  }
  let s=0,z=0;
  for(const x of a){s+=x*x;z+=x;}
  if(!s||z<0.035*W*H||z>0.96*W*H)return;
  const scale=1/Math.sqrt(s);
  for(let i=0;i<a.length;i++)a[i]*=scale;
  return a;
}
function score(a,b){
  if(Math.abs(a.width-b.width)>Math.max(2,0.16*Math.max(a.width,b.width))||
     Math.abs(a.height-b.height)>Math.max(2,0.16*Math.max(a.height,b.height)))return 0;
  let sum=0;
  for(let i=0;i<a.v.length;i++)sum+=a.v[i]*b.v[i];
  return Math.min(1,sum);
}
const within=(n,r)=>n.x>=r.x&&n.y>=r.y&&n.x+n.width<=r.x+r.width&&n.y+n.height<=r.y+r.height;
const onLine=(n,r)=>within(n,r)&&Math.abs((n.y+n.height/2)-(r.y+r.height/2))<=r.height/5;
// A flat row may have no separator. Otherwise both its top and bottom
// edges can reveal an intervening gap between consecutive controls.
function boundary(f,r){
  function edge(y){
    if(y===0||y===f.height)return true;
    let n=0;
    for(let k=1;k<=9;k++){
      const x=r.x+Math.floor(k*r.width/10);
      if(f.pixels.readUIntBE(at(f,x,y-1),3)!==f.pixels.readUIntBE(at(f,x,y),3))n++;
    }
    return n>=7;
  }
  return edge(r.y)&&edge(r.y+r.height);
}
function discover(f,tokens,r){
  if(!r||r.height<12||r.height>256||r.width<r.height||r.height*3>f.height)return;
  const initial=tokens.filter(t=>onLine(t,r));
  if(!initial.length||initial.length>4)return;
  const fits=box=>{
    if(box.y<0||box.y+box.height>f.height)return false;
    const group=tokens.filter(n=>onLine(n,box));
    return group.length===initial.length&&group.every((n,i)=>Math.abs(n.x-initial[i].x)<=4);
  };
  const steps=[];
  if(boundary(f,r)){
    for(let gap=0;gap<=r.height/2;gap++){
      const d=r.height+gap;
      if([-d,d].some(offset=>{
        const box={...r,y:r.y+offset};
        return fits(box)&&boundary(f,box);
      }))steps.push(d);
    }
  }
  if(steps.length>1)return;
  const stride=steps[0]??r.height;
  const slots=[r];
  for(const sign of [-1,1])for(let y=r.y+sign*stride;;y+=sign*stride){
    const box={...r,y};
    if(!fits(box)||stride!==r.height&&!boundary(f,box))break;
    slots.push(box);
    if(slots.length>32)return;
  }
  if(slots.length<3)return;
  return slots.sort((a,b)=>a.y-b.y);
}
const close=(a,b)=>Math.abs(a.x-b.x)<=4&&Math.abs(a.y+a.height/2-b.y-b.height/2)<=6;
const xy=t=>({x:t.x,y:t.y,height:t.height});
// Keep all non-varying pixels, including heading, field names, separators
// and any icon beside the variable content. Require flat backing on every
// side of a proposed word. Never clear a whole menu or a whole header.
function surroundings(frame,tokens){
  const {width:w,height:h,pixels:p}=frame,clean=Buffer.from(p);
  const fills=[];
  for(const t of tokens){
    const x=t.x-3,y=t.y-3,right=t.x+t.width+3,bottom=t.y+t.height+3;
    if(x<0||y<0||right>w||bottom>h)return;
    const bg=p.readUIntBE(at(frame,x,y),3);
    for(let j=y;j<bottom;j++){
      const start=at(frame,x,j),end=at(frame,right,j);
      if(p.readUIntBE(start,3)!==bg||p.readUIntBE(end-3,3)!==bg)return;
      if(j===y||j===bottom-1)for(let k=start;k<end;k+=3)if(p.readUIntBE(k,3)!==bg)return;
      clean.fill(p.subarray(start,start+3),start,end);
    }
    fills.push(bg);
  }
  return {context:hash(clean),fills,clean};
}
function read(frame,tokens,slots,model){
  const groups=slots.map(r=>tokens.filter(n=>onLine(n,r)));
  const external=tokens.filter(n=>!slots.some(r=>within(n,r)));
  const choices=[];
  for(let col=0;col<groups[0].length;col++){
    if(!groups.every(g=>g.length===groups[0].length))return;
    const items=groups.map(g=>g[col]);
    // In particular, repeated radio indicators are not names.
    if(items.some((a,i)=>items.slice(0,i).some(b=>score(a,b)>0.94)))continue;
    const refs=[];
    let ambiguous=false;
    for(const n of external){
      const scores=items.map((item,row)=>({row,s:score(n,item)})).sort((a,b)=>b.s-a.s);
      if(scores[0].s<0.88)continue;
      if(scores[0].s-scores[1].s<0.08){ambiguous=true;break;}
      refs.push({token:n,row:scores[0].row});
    }
    if(ambiguous||!refs.length||refs.length>12||new Set(refs.map(r=>r.row)).size!==refs.length)continue;
    choices.push({items,refs});
  }
  if(choices.length!==1)return;
  const {items,refs}=choices[0];
  const masks=[...items,...refs.map(n=>n.token)];
  if(model&&(masks.length!==model.locations.length||masks.some((n,i)=>!close(n,model.locations[i]))))return;
  const base=surroundings(frame,masks);
  if(!base||model&&base.context!==model.context)return;
  return {items,refs,locations:masks.map(xy),context:base.context,token:hash(frame.pixels)};
}
// A verified provider can demonstrate slightly different rasterizations
// of the same edge (e.g. a selected radio mark). Do not grant a local
// action credit for a new variant. Never vary flat background pixels.
function edgeVariant(reference,other,width){
  let budget=Math.min(128,Math.floor(other.length/3/256));
  const stride=width*3;
  for(let i=0;i<other.length;i+=3){
    let change=0;
    for(let c=i;c<i+3;c++)change=Math.max(change,Math.abs(other[c]-reference[c]));
    if(!change)continue;
    if(change>24||--budget<0||i<stride||i>=other.length-stride||
       i%stride===0||i%stride===stride-3)return false;
    let edge=false;
    for(const offset of [-stride-3,-stride,-stride+3,-3,3,stride-3,stride,stride+3])
      for(let c=i;c<i+3;c++)if(Math.abs(reference[c]-reference[c+offset])>=32)edge=true;
    if(!edge)return false;
  }
  return true;
}
// A confirmed native radio can rasterize a little differently on a new
// scan line. Require both the old edge budget and containment of *every*
// changed pixel inside that exact indicator, disjoint from the item text.
function indicatorVariant(reference,other,row,item,ticket){
  if(!ticket||!same(row,ticket.row)||!within(ticket.box,row))return false;
  const b=ticket.box;
  if(!(b.x+b.width<=item.x-3||item.x+item.width+3<=b.x||
       b.y+b.height<=item.y-3||item.y+item.height+3<=b.y))return false;
  if(!edgeVariant(reference,other,row.width))return false;
  for(let i=0;i<other.length;i+=3){
    if(reference.readUIntBE(i,3)===other.readUIntBE(i,3))continue;
    const offset=i/3;
    if(!inside({x:row.x+offset%row.width,y:row.y+Math.floor(offset/row.width)},b))return false;
  }
  ticket.used=true;
  return true;
}
function createVisualMatch({motion,shadowMatches,visualProfiles,allowFlat=false},arrange){
  if(visualProfiles)return require('./visual-profiles.cjs').createProfiles({
    limit:visualProfiles,motion,surroundings,score,marks,allowFlat,
    make:normalize=>createVisualMatch({motion,shadowMatches},normalize)});
  let model,pending,suspended=false,checks=0,list=[];
  const seen=new Set(),outputs=[],positions=new Set();
  const habit={sinceAudit:0};
  const ready=()=>!suspended&&checks===shadowMatches;
  const counts=()=>({visualMatch:true,checks,examples:seen.size,storedHabits:model?1:0,
    regions:model?.refs??0,candidates:list.length,minimumFields:null,repairs:0,
    readyHabits:Number(ready()),repeatHabits:0,suspended});
  function veto(){
    suspended=true;pending=model=undefined;checks=0;list=[];
    seen.clear();outputs.length=0;positions.clear();
  }
  function effect(before,after,action,r,item,teach=false,ticket){
    if(!inside(action,r)||!same(r,motion.extent(before,after)))return;
    const on=marks(after)?.filter(n=>onLine(n,r)&&close(item,n));
    if(on?.length!==1||score(on[0],item)<0.88)return;
    const a=surroundings(after,on);
    if(!a)return;
    const color=a.fills[0],paint=motion.cut({...after,pixels:a.clean},r);
    const old=before.pixels.readUIntBE(at(before,item.x-3,item.y-3),3);
    if(diff(old,color)<32)return;
    // A border and a few changed pixels are not a full row selection.
    let painted=0;
    for(let y=r.y;y<r.y+r.height;y++)for(let x=r.x;x<r.x+r.width;x++)
      if(after.pixels.readUIntBE(at(after,x,y),3)===color)painted++;
    if(painted<r.width*r.height/2)return;
    if(model){
      const id=hash(paint);
      if(!model.variants.has(id)){
        if(ticket&&!teach&&ready()&&indicatorVariant(model.paint,paint,r,item,ticket))return paint;
        if(!teach||ready()||model.variants.size>=4||!edgeVariant(model.paint,paint,r.width))return;
        model.variants.add(id);
      }
    }
    return paint;
  }
  function locate(rule,v){
    if(rule.kind==='row')return rule.index;
    if(rule.kind==='appearance')return v.items.findIndex(n=>score(n,rule.glyph)>=0.94);
    const row=v.refs[rule.index].row+rule.offset;
    return row>=0&&row<v.items.length?row:-1;
  }
  function parse(frame,parts,slots){
    const v=read(frame,parts,slots,arrange?undefined:model);
    if(!v)return;
    v.slots=slots;
    if(arrange){
      const layout=arrange(frame,parts,slots,v);
      if(!layout||model&&model.identity!==layout.identity)return;
      const moved=!!model&&model.arrangement!==layout.arrangement;
      if(moved&&!ready())return;
      if(model&&v.items.some(n=>Math.abs(n.x-model.locations[0].x)>4))return;
      Object.assign(v,layout,{moved});
    }
    return v;
  }
  function lookup(frame,out,parts){
    Object.assign(out,{votes:0,unseenRules:0,repaired:false,previousMinimum:null,alternativeOrder:null});
    pending=undefined;
    if(suspended)return {miss:'suspended'};
    if(!model)return {miss:'collecting'};
    if(frame.width!==model.width||frame.height!==model.height)return {miss:'changed-control'};
    parts??=marks(frame);
    const slots=arrange&&parts?discover(frame,parts,model.slots[0]):model.slots;
    if(!parts||!slots||!(pending=parse(frame,parts,slots)))return {miss:'unseen-pixels'};
    if(list.length!==1)return {miss:'divided-vote'};
    const rule=list[0];
    if(rule.kind!=='relative'||rule.offset!==0)return {miss:'no-explanation'};
    const row=locate(rule,pending);
    pending.predicted=row;
    out.votes=1;
    return {habit,guess:{action:center(pending.slots[row])}};
  }
  function confirms(h,before,action,after,ticket){
    const i=pending?.predicted;
    // Before promotion only an independently verified agent can get here.
    return h===habit&&i!==undefined&&effect(before,after,action,pending.slots[i],pending.items[i],!ready(),ticket)!==undefined;
  }
  // A read-only retrospective check. No training, pending prediction or
  // credit is altered. An old incompatible effect vetoes the current rule.
  function compatible(frame,action,after){
    if(!ready()||list.length!==1)return false;
    const parts=marks(frame);
    if(!parts)return true;
    const slots=arrange?discover(frame,parts,model.slots[0]):model.slots;
    const view=slots&&parse(frame,parts,slots);
    if(!view)return true;
    const i=locate(list[0],view);
    return effect(frame,after(),action,slots[i],view.items[i])!==undefined;
  }
  function observe(before,after,action,h,guess,out){
    if(suspended)return;
    const r=motion.extent(before,after);
    if(!model){
      const parts=marks(before),slots=parts&&discover(before,parts,r);
      if(!slots||!(pending=parse(before,parts,slots)))return;
      const row=slots.indexOf(r),item=pending.items[row];
      const paint=effect(before,after,action,r,item);
      if(paint===undefined)return;
      model={width:before.width,height:before.height,slots,paint,variants:new Set([hash(paint)]),locations:pending.locations,
        refs:pending.refs.length,context:pending.context,identity:pending.identity,arrangement:pending.arrangement};
      list=[{kind:'row',index:row},{kind:'appearance',glyph:item},
        ...pending.refs.map((ref,index)=>({kind:'relative',index,offset:row-ref.row}))];
    }
    if(!pending)return;
    const row=pending.slots.findIndex(box=>same(box,r)),v=pending;
    pending=undefined;
    if(row<0||effect(before,after,action,r,v.items[row],true)===undefined){
      out.counterexample=true;return veto();
    }
    const n=list.length;
    list=list.filter(rule=>locate(rule,v)===row);
    if(n!==list.length)out.counterexample=true;
    if(!list.length||guess&&!out.agreed){out.counterexample=true;return veto();}
    if(guess&&out.agreed)habit.sinceAudit=0;
    if(ready()||seen.has(v.token))return;
    if(seen.size>=64)return veto();
    const ref=v.refs.find(t=>t.row===row);
    // Use the same visual equivalence as the decision. Raster noise, a
    // different destination row or a different set of distractors cannot
    // turn a previously seen output into an independent check.
    const fresh=ref&&outputs.every(t=>score(t,ref.token)<0.88);
    if(guess&&out.agreed&&fresh&&positions.size>=2){
      checks++;out.shadowAccepted=true;
    }
    seen.add(v.token);positions.add(row);
    if(ref)outputs.push(ref.token);
  }
  return {counts,lookup,observe,confirms,available:ready,repeatReady:()=>false,
    identity:()=>model&&(model.identity??'flat/'+model.context),compatible,
    accepts:()=>!!pending,moved:()=>pending?.moved===true,
    local:h=>{h.sinceAudit++;pending=undefined;},veto};
}
module.exports={createVisualMatch};
