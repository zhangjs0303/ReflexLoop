'use strict';

// Discover candidate permutations from *observed* local effects. The
// caller supplies no task name, recognizer, list of icons or slot boxes.
const {createHash}=require('node:crypto');
const {deflateRawSync,inflateRawSync}=require('node:zlib');
const {createSceneMemory}=require('./agent-scenes.cjs');
const {createOrderMemory,describe}=require('./agent-order.cjs');
const {compileBound}=require('./pixel-bound.cjs');
const hash=x=>createHash('sha256').update(x).digest('hex');
const sameSize=(a,b)=>a.width===b.width&&a.height===b.height;
const same=(a,b)=>a&&b&&sameSize(a,b)&&a.x===b.x&&a.y===b.y;
const inside=(p,r)=>p.x>=r.x&&p.x<r.x+r.width&&p.y>=r.y&&p.y<r.y+r.height;
const overlap=(a,b)=>Math.abs(a.x-b.x)<a.width&&Math.abs(a.y-b.y)<a.height;
const signature=ids=>[...ids].sort().join('/');
const frameKey=frame=>frame.width+'x'+frame.height+':'+hash(frame.pixels);
const defaults=()=>({unseenRules:0,votes:0,repaired:false,previousMinimum:null,alternativeOrder:null});

function createAutoMemory({fixed,motion,shadowMatches}){
  const base=createSceneMemory({sceneLimit:4,fixed,motion,shadowMatches});
  const groups=[],catalog=new Map(),evidence=[],blocked=new Set(),seen=new Set();
  let selection,mechanism='none',paused=false,bytes=0,raw=0;
  function veto(){
    paused=true;selection=undefined;mechanism='none';base.veto();
    groups.length=evidence.length=0;catalog.clear();blocked.clear();seen.clear();
  }
  function counts(){
    const value=selection?.memory.counts()??base.counts();
    const {regions,candidates,minimumFields,repairs,examples,storedHabits,
      readyHabits,repeatHabits,suspended}=value;
    return {auto:true,mechanism,orderGroups:groups.length,
      identityReady:groups.reduce((sum,g)=>sum+g.memory.counts().identityReady,0),
      regions,candidates,minimumFields,repairs,examples,storedHabits,
      readyHabits,repeatHabits,suspended:paused||suspended};
  }
  function member(g,frame){
    if(!sameSize(g,frame))return;
    const ids=g.slots.map(r=>hash(motion.cut(frame,r)));
    if(signature(ids)!==g.signature)return;
    return describe(frame,g.slots,motion);
  }
  function teach(g,before,after,action,rect,view,out,prediction){
    if(!rect||!inside(action,rect)||!g.slots.some(s=>same(s,rect))){
      // Even an older action outside the toolbar defeats an interpretation
      // of this same screen as a command to choose one of the icons.
      g.denied.add(view.scene);
      g.memory.deny(view.scene);
      if(prediction?.guess)out.counterexample=true;
      return;
    }
    const line=view.ids.join('/');
    if(g.first&&line!==g.first)g.moved=true;
    g.first??=line;
    g.memory.observe(before,after,action,prediction?.habit,prediction?.guess,out);
    for(const scene of g.denied)g.memory.deny(scene);
    if(g.memory.counts().suspended)veto();
  }
  // To discover a group the current raster must actually show >=3
  // different, previously clicked appearances at nonoverlapping positions
  // learned from clicks. Equal dimensions alone never establish membership.
  function discover(before,rect){
    if(!rect||rect.width<3||rect.height<3||
       rect.width*rect.height>Math.min(262144,before.width*before.height/4))return;
    const {width,height}=before,key=[width,height,rect.width,rect.height].join(',');
    let entry=catalog.get(key);
    if(!entry)catalog.set(key,entry={boxes:[],icons:new Set()});
    if(!entry.boxes.some(b=>same(b,rect)))entry.boxes.push(rect);
    entry.icons.add(hash(motion.cut(before,rect)));
    if(entry.boxes.length<3||entry.icons.size<3)return;
    if(entry.boxes.length*rect.width*rect.height*3>32*1024*1024)return veto();
    const slots=entry.boxes.filter(b=>entry.icons.has(hash(motion.cut(before,b))));
    if(slots.length<3||slots.length>8||slots.some((r,i)=>slots.slice(0,i).some(s=>overlap(s,r))))return;
    const view=describe(before,slots,motion);
    if(!view)return;
    const sig=signature(view.ids);
    const id=JSON.stringify([key,slots,sig]);
    if(groups.some(g=>g.id===id))return;
    if(groups.length>=4)return veto();
    const g={id,width,height,slots,signature:sig,denied:new Set(),moved:false,
      memory:createOrderMemory({motion,shadowMatches})};
    groups.push(g);
    // Include negative evidence from before discovery. This rebuild earns
    // no shadow credits, even for views that can now be predicted.
    const decode=data=>({width,height,pixels:inflateRawSync(data,{maxOutputLength:3*width*height})});
    for(const r of evidence){
      if(!sameSize(g,r))continue;
      const first=decode(r.before),view=member(g,first);
      if(view)teach(g,first,decode(r.after),r.action,r.rect,view,{});
      if(paused)return;
    }
  }
  function lookup(frame,out){
    selection=undefined;mechanism='none';Object.assign(out,defaults());
    if(paused)return {miss:'auto-limit'};
    const other={},proposal=base.lookup(frame,other);
    const owners=[];
    for(const g of groups){
      if(!g.moved||g.memory.counts().regions!==g.slots.length)continue;
      const view=member(g,frame);
      if(!view)continue;
      const info={},answer=g.memory.lookup(frame,info);
      if(g.denied.has(view.scene)){
        if(answer.guess||answer.miss!=='order-unseen')owners.push({denied:true});
        continue;
      }
      if(answer.miss!=='order-unseen')owners.push({g,answer,info});
    }
    // Recency cannot settle collisions. A rule in shadow can veto a
    // promoted rival. Also refuse partial searches or an ambiguous scene.
    const claim=owners[0];
    if((blocked.size&&blocked.has(frameKey(frame)))||owners.length>1||claim?.denied||
       (claim&&(proposal.guess||base.counts().mechanism==='ambiguous'))){
      mechanism='ambiguous';
      blocked.add(frameKey(frame));
      if(blocked.size>64)veto();
      return {miss:'auto-conflict'};
    }
    if(claim){
      mechanism='order';selection=claim.g;
      Object.assign(out,claim.info);
      return claim.answer;
    }
    Object.assign(out,other);mechanism=base.counts().mechanism;
    return proposal;
  }
  function record(before,after,action,rect){
    if(paused)return false;
    const token=frameKey(before)+'/'+action.x+','+action.y+'/'+hash(after.pixels);
    if(!seen.has(token)){
      if(evidence.length>=128||(raw+=2*before.pixels.length)>256*1024*1024)return veto();
      const pack=p=>deflateRawSync(p.pixels,{level:1});
      const a=pack(before),b=pack(after);
      if((bytes+=a.length+b.length)>32*1024*1024)return veto();
      seen.add(token);
      evidence.push({width:before.width,height:before.height,before:a,after:b,action,rect});
    }
    return true;
  }
  // A selection explained by another mechanism remains evidence against
  // conflicting controls. It must not allocate a panel or earn shadow credit.
  function remember(before,after,action){
    if(!record(before,after,action,motion.extent(before,after)))return false;
    if(!base.remember(before,after,action)){veto();return false;}
    for(const g of groups){
      const view=member(g,before);
      if(view){g.denied.add(view.scene);g.memory.deny(view.scene);}
    }
    return true;
  }
  // Only use this after a rule is immutable. Check older observations
  // including screens on which the rule was not yet recognizable.
  const reviewed=new WeakMap();
  function permits(rule,frame){
    if(paused)return false;
    let budget=128*1024*1024;
    for(let i=reviewed.get(rule)??0;i<evidence.length;i++){
      const row=evidence[i];
      if(!sameSize(row,frame))continue;
      const {width,height}=row,n=3*width*height;
      if((budget-=2*n)<0)return false;
      const decode=b=>({width,height,pixels:inflateRawSync(b,{maxOutputLength:n})});
      if(!rule.compatible(decode(row.before),row.action,()=>decode(row.after)))return false;
    }
    reviewed.set(rule,evidence.length);
    return true;
  }
  function observe(before,after,action,habit,guess,out){
    const rect=motion.extent(before,after);
    if(!record(before,after,action,rect))return;
    if(selection||mechanism==='ambiguous'){
      // Preserve evidence against *other* rules without crediting them.
      if(!base.remember(before,after,action))return veto();
    }else{
      base.observe(before,after,action,habit,guess,out);
      mechanism=base.counts().mechanism;
    }
    for(const g of groups){
      const view=member(g,before);
      if(!view)continue;
      const eligible=selection===g;
      teach(g,before,after,action,rect,view,eligible?out:{},eligible?{habit,guess}:undefined);
      if(paused)return;
    }
    if(rect&&inside(action,rect))discover(before,rect);
  }
  const current=()=>selection?.memory??base;
  return {counts,lookup,observe,veto,remember,permits,confirms:(...args)=>current().confirms(...args),
    available:h=>current().available(h),repeatReady:h=>current().repeatReady(h),
    local:h=>current().local(h)};
}
// Keep *all* irredundant explanations, not just the shortest one.
// Dropping a field requires an observed single-coordinate change with
// unchanged action for at least two distinct actions. This is an empirical
// gate, not a guarantee about unobserved interactions between fields.
function compileContrast(rows,dimensions,limit=12){
  const {data,minimum,minimal,order,matches}=compileBound(rows,dimensions,limit,true);
  const full=(1<<dimensions)-1,stable=new Uint8Array(dimensions);
  const single=n=>n!==0&&(n&(n-1))===0;
  for(let i=0;i<data.length;i++)for(let j=0;j<i;j++){
    const a=data[i],b=data[j];
    if(a.y!==b.y)continue;
    const diff=full^matches(a.v,b.v);
    if(single(diff))stable[31-Math.clz32(diff)]|=1<<a.y;
  }
  let witnessed=0;
  for(let j=0;j<dimensions;j++)if(stable[j]&&!single(stable[j]))witnessed|=1<<j;
  const ok=m=>order[m]<=limit&&(m|witnessed)===full;
  const signature=minimal.map(m=>ok(m)?m:~m).join(',');
  function query(vector){
    if(!Array.isArray(vector)||vector.length!==dimensions||
      !Array.from(vector).every(n=>Number.isInteger(n)&&n>=0&&n<=15))throw Error('bad-vector');
    const labels=new Uint8Array(1<<dimensions);
    for(const r of data)labels[matches(r.v,vector)]|=1<<r.y;
    const exact=labels[full];
    if(single(exact))return {answer:31-Math.clz32(exact),alternativeOrder:null,
      votes:1,unknown:0,miss:undefined};
    for(let b=1;b<=full;b*=2)
      for(let i=0;i<=full;i++)if(!(b&i))labels[i]|=labels[i|b];
    let unknown=0,votes=0,choices=0,alternativeOrder=null;
    for(const m of minimal){
      if(!ok(m)||!labels[m])unknown++;
      choices|=labels[m];
      if(unknown||!single(choices))alternativeOrder??=order[m];
    }
    for(let b=choices;b;b&=b-1)votes++;
    const miss=!minimal.length?'no-explanation':votes>1?'divided-vote':
      unknown?'unseen-tuple':undefined;
    return {answer:miss?undefined:31-Math.clz32(choices),unknown,votes,alternativeOrder,miss};
  }
  return {minimum,candidates:minimal.length,signature,query};
}
module.exports={createAutoMemory,compileContrast};
