'use strict';

// One host-authorized family of rearrangeable, reversible controls.
// Only verified *agent* actions expose the footprint of an individual
// control. Nothing in the input describes slots, icons, labels or tasks.
// The offline inspector uses the same learner. Its six small teaching
// frames can be compared verbatim without compression or digesting.
const native=typeof module==='object'&&module.exports;
const {deflateRawSync,inflateRawSync}=native?require('node:zlib'):{
  deflateRawSync:x=>Uint8Array.from(x),inflateRawSync:x=>x
};
const hash=native?data=>require('node:crypto').createHash('sha256').update(data).digest('hex'):data=>{
  if(typeof data==='string')return data;
  const parts=[];
  for(let i=0;i<data.length;i+=8192)parts.push(String.fromCharCode(...data.subarray(i,i+8192)));
  return btoa(parts.join(''));
};
const same=(a,b)=>a.width===b.width&&a.height===b.height;
const at=(a,b)=>a.x===b.x&&a.y===b.y;
const within=(p,r)=>p.x>=r.x&&p.x<r.x+r.width&&p.y>=r.y&&p.y<r.y+r.height;
const intersects=(a,b)=>Math.abs(a.x-b.x)<a.width&&Math.abs(a.y-b.y)<a.height;
const maxBytes=32*1024*1024;

// Hash every pixel not in a learned control in its original location.
// Sorting ONLY the observed control identities gives an exact multiset.
// A changed instruction or distractor therefore cannot disappear into a mask.
function describe(frame,slots,motion){
  const {width,height,pixels}=frame;
  const rest=Uint8Array.from(pixels);
  const ids=slots.map(r=>{
    const id=hash(motion.cut(frame,r));
    for(let j=0;j<r.height;j++){
      const start=((j+r.y)*width+r.x)*3;
      rest.fill(0,start,start+3*r.width);
    }
    return id;
  });
  if(new Set(ids).size!==ids.length)return;
  const scene=hash(JSON.stringify([width,height,hash(rest),[...ids].sort()]));
  return {ids,scene};
}

function createOrderMemory({motion,shadowMatches}){
  const slots=[],contexts=new Map(),icons=new Set(),rows=new Map();
  let screen,paused=false,held=0,units=0;
  function veto(){
    paused=true;
    contexts.clear();rows.clear();icons.clear();slots.length=held=units=0;
  }
  const ready=h=>!!h&&!paused&&!h.conflict&&h.varied&&h.support>=shadowMatches;
  function counts(){
    const all=[...contexts.values()],live=all.filter(ready);
    return {reorder:true,icons:icons.size,contexts:contexts.size,identityReady:live.length,
      examples:rows.size,regions:slots.length,
      candidates:all.reduce((n,h)=>n+Number(!h.identityChanged)+Number(!h.varied),0),
      minimumFields:null,repairs:0,storedHabits:new Set(all.map(h=>h.id)).size,
      readyHabits:new Set(live.map(h=>h.id)).size,repeatHabits:0,suspended:paused};
  }

  // A click on A at the left could mean either "left" or "A". Exclude
  // the fixed slot only after a verified choice of A elsewhere. Picking B
  // under the same visible context defeats the identity explanation too.
  function register(frame,row,out){
    const view=describe(frame,slots,motion);
    if(!view)return;
    const {ids,scene}=view;
    for(const id of ids)icons.add(id);
    if(icons.size>8)return veto();
    const id=ids[row.slot];
    let h=contexts.get(scene);
    if(!h){
      if(contexts.size>=32)return veto();
      h={id,slot:row.slot,varied:false,identityChanged:false,conflict:false,support:0,sinceAudit:0,
        dx:row.dx,dy:row.dy,on:row.on,seen:new Set()};
      contexts.set(scene,h);
    }
    if(h.slot!==row.slot)h.varied=true;
    if(id!==h.id)h.identityChanged=true;
    if(id!==h.id||row.on!==h.on){
      h.conflict=true;h.support=0;
      if(out)out.counterexample=true;
    }
    const order=ids.join('.');
    const fresh=!h.seen.has(order);
    h.seen.add(order);
    return {h,fresh};
  }
  function rebuild(){
    // Enlarging the set of slots changes which examples are equivalent.
    // Reindex *all* independent observations, including counterexamples.
    // Never relabel the old answers as predictions of the new rule.
    contexts.clear();icons.clear();
    if(slots.length<3)return;
    const n=3*screen.width*screen.height;
    for(const row of rows.values()){
      const pixels=inflateRawSync(row.rgb,{maxOutputLength:n});
      register({...screen,pixels},row);
      if(paused)return;
    }
  }
  function lookup(frame,out){
    Object.assign(out,{unseenRules:0,votes:0,previousMinimum:null,alternativeOrder:null,repaired:false});
    if(paused)return {miss:'order-limit'};
    if(slots.length<3)return {miss:'order-collecting'};
    if(!same(screen,frame))return {miss:'order-unseen'};
    const view=describe(frame,slots,motion);
    if(!view)return {miss:'order-ambiguous'};
    const h=contexts.get(view.scene);
    if(!h)return {miss:'order-unseen'};
    if(h.conflict)return {miss:'order-conflict'};
    if(!h.varied)return {miss:'order-ambiguous'};
    const r=slots[view.ids.indexOf(h.id)];
    // A further copy elsewhere or incomplete search forbids reuse.
    // uniqueTarget only checks ambiguity. Membership itself was exact.
    const search={};
    const unique=motion.uniqueTarget({screen,...r,off:motion.cut(frame,r)},frame,search);
    if(search.incomplete||!unique||!at(r,unique))return {miss:'order-ambiguous'};
    out.votes=1;
    return {habit:h,guess:{action:{op:'click',x:r.x+h.dx,y:r.y+h.dy}}};
  }
  function confirms(h,before,action,after){
    const r=motion.extent(before,after);
    return !!r&&within(action,r)&&slots.some(box=>same(r,box)&&at(r,box))&&
      hash(motion.cut(before,r))===h.id&&hash(motion.cut(after,r))===h.on;
  }
  function observe(before,after,action,habit,guess,out){
    if(paused)return;
    const r=motion.extent(before,after);
    if(guess&&!out.agreed)out.counterexample=true;
    if(!r||!within(action,r)||r.width<3||r.height<3||
      r.width*r.height>Math.min(262144,before.width*before.height/4)||
      (screen&&!same(before,screen))||(slots.length&&!same(slots[0],r)))return veto();
    screen??={width:before.width,height:before.height};
    let slot=slots.findIndex(b=>at(b,r));
    const changed=slot===-1;
    if(changed){
      if(slots.length>=8||slots.some(b=>intersects(b,r)))return veto();
      slot=slots.push(r)-1;
    }
    const on=hash(motion.cut(after,r));
    const key=hash(before.pixels)+'.'+slot+'.'+on;
    if(habit)habit.sinceAudit=0;
    if(rows.has(key))return;
    if(rows.size>=64||(units+=before.pixels.length)>128*1024*1024)return veto();
    const rgb=deflateRawSync(before.pixels,{level:1});
    if((held+=rgb.length)>maxBytes)return veto();
    const row={rgb,slot,on,dx:action.x-r.x,dy:action.y-r.y};
    rows.set(key,row);
    if(changed)return rebuild();
    if(slots.length<3)return;
    const found=register(before,row,out);
    if(found&&found.fresh&&habit===found.h&&guess&&out.agreed&&!habit.conflict&&!ready(habit)){
      habit.support++;
      out.shadowAccepted=true;
    }
  }
  function deny(scene){
    const h=contexts.get(scene);
    if(h){h.conflict=true;h.support=0;}
  }
  return {counts,lookup,observe,deny,available:ready,confirms,local:h=>{h.sinceAudit++;},
    veto,repeatReady:()=>false};
}
if(native)module.exports={createOrderMemory,describe};
