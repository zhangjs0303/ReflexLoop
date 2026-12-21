'use strict';

// One stable authority, multiple interleaved reversible surfaces. The host
// supplies no panel name, icon box, recognizer choice or next-view label.
const {createPixelHabits}=require('./pixel-habits.cjs');
const {createHash}=require('node:crypto');
const {deflateRawSync,inflateRawSync}=require('node:zlib');

// Recheck even the verified turns that did not earn a panel or a movable
// template. Store decoded RGB only, never PNG metadata. A positive local
// action never enters this ledger. Reaching a budget cannot turn a veto
// into silence, so a partial review is never enough to dispatch.
function evidence(){
  const rows=[],seen=new Set(),checked=new WeakMap();
  let bytes=0;
  const pack=im=>deflateRawSync(im.pixels,{level:1});
  function add(before,after,action){
    const key=createHash('sha256').update(JSON.stringify([before.width,before.height,action.x,action.y]))
      .update(before.pixels).update(after.pixels).digest('hex');
    // Still perform the independent review, but don't spend the evidence
    // budget again or change the ownership of the first receipt.
    if(seen.has(key))return {};
    if(rows.length>=256)return;
    const row={width:before.width,height:before.height,a:pack(before),b:pack(after),action};
    bytes+=row.a.length+row.b.length;
    if(bytes>32*1024*1024)return;
    rows.push(row);seen.add(key);
    return row;
  }
  function audit(key,check,size,first=checked.get(key)??0){
    let budget=128*1024*1024;
    for(let j=first;j<rows.length;j++){
      const row=rows[j],{width,height}=row;
      if(row.owner===key||size.width!==width||size.height!==height)continue;
      const n=width*height*3;
      if((budget-=2*n)<0)return false;
      const recover=buf=>({width,height,pixels:inflateRawSync(buf,{maxOutputLength:n})});
      if(!check(recover(row.a),row.action,()=>recover(row.b)))return false;
    }
    checked.set(key,rows.length);
    return true;
  }
  return {add,audit,clear:()=>{rows.length=bytes=0;seen.clear();}};
}

// This test only nominates a possible fixed panel. It CANNOT authorize a
// prediction. Every changed pixel still goes through the factor learner.
function fits(panel,frame){
  const {base,controls}=panel;
  const {pixels,width,height}=frame;
  if(width!==base.width||height!==base.height)return false;
  for(const {rect:r,off} of controls){
    const n=3*r.width;
    for(let j=0;j<r.height;j++){
      const i=3*((r.y+j)*width+r.x);
      if(off.compare(pixels,i,i+n,j*n,j*n+n)!==0)return false;
    }
  }
  const p=base.pixels,limit=Math.min(262144,Math.floor(width*height/3));
  let changed=0;
  for(let i=0;i<p.length;i+=3){
    if((p[i]!==pixels[i]||p[i+1]!==pixels[i+1]||p[i+2]!==pixels[i+2])&&++changed>limit)
      return false;
  }
  return true;
}

function createSceneMemory({sceneLimit,fixed,motion,shadowMatches}){
  const panels=new Map(),empty=fixed().counts(),conflicts=new Set();
  const ledger=evidence();
  let active,mechanism='none',hit,paused=false;
  function permitsMove(model){
    return ledger.audit(model,(before,action,after)=>{
      const match=motion.matchScenes([model],before);
      if(match.incomplete)return false;
      return !match.hits.length||motion.confirms(model,match.hits[0].guess,action,after());
    },model.screen);
  }
  function permitsFixed(p){
    // A new observation can change the set of compatible functions. Repeat
    // this audit for old, unassigned inputs after every model revision.
    return ledger.audit(p.token,(before,action,after)=>{
      if(!fits(p,before))return true;
      const past=p.memory.lookup(before,{});
      return !past.guess||p.memory.confirms(past.habit,before,action,after());
    },p.base,p.dirty?0:undefined);
  }
  const moving=createPixelHabits({motion,shadowMatches,enabled:true,maxHabits:sceneLimit,
    getPaint:()=>null,retainFull:true,allowPair:permitsMove,
    // A new click could be a button or a translating object. Retire only
    // the exact single observation that has now paired geometrically. No
    // independent agreement, audit state or readiness is transferred.
    onPair(seeds){
      for(const [key,p] of panels){
        if(p.memory.counts().examples===1&&seeds.some(s=>s.before===p.base))
          panels.delete(key);
      }
    }
  });

  function counts(){
    const group=moving.counts(),state=active?.memory.counts()??empty;
    return {...state,sceneLimit,panels:panels.size,panel:active?.id??null,mechanism,
      motionHabits:group.storedHabits,motionReady:group.readyHabits,
      suspended:paused||state.suspended};
  }
  const hash=f=>createHash('sha256').update(f.width+'x'+f.height+'|').update(f.pixels).digest('hex');
  function block(frame){
    if(conflicts.size>=64){veto();return;}
    conflicts.add(hash(frame));
  }
  function veto(){
    paused=true;panels.clear();moving.clear();ledger.clear();active=hit=undefined;
  }
  function lookup(frame,out){
    active=hit=undefined;mechanism='none';
    Object.assign(out,{unseenRules:0,votes:0,repaired:false,previousMinimum:null,alternativeOrder:null});
    if(paused)return {miss:'suspended'};
    if(conflicts.size&&conflicts.has(hash(frame))){
      mechanism='ambiguous';
      return {miss:'ambiguous-scene'};
    }
    const candidates=[];
    for(const p of panels.values())if(fits(p,frame))candidates.push(p);
    // A partial template search cannot rule out a rival. Neither confidence,
    // arrival order nor promotion can break a tie between recognizers.
    const found=moving.lookup(frame,{});
    if(found.incomplete){mechanism='ambiguous';return {miss:'search-limit'};}
    if(found.conflict||candidates.length+Number(!!found.guess)>1){
      block(frame);mechanism='ambiguous';return {miss:'ambiguous-scene'};
    }
    if(found.guess){
      if(!permitsMove(found.habit.model)){
        moving.veto(found.habit,frame);mechanism='ambiguous';
        return {miss:'ambiguous-scene'};
      }
      hit=found.guess;
      mechanism='motion';
      return found;
    }
    if(candidates.length){
      active=candidates[0];mechanism='fixed';
      const prediction=active.memory.lookup(frame,out);
      if(prediction.guess){
        if(!permitsFixed(active)){
          active.memory.veto();delete out.habit;
          return {miss:'suspended'};
        }
        active.dirty=false;
      }
      return prediction;
    }
    return {miss:panels.size>=sceneLimit?'scene-limit':found.miss??'collecting'};
  }
  function available(h){
    return mechanism==='motion'?moving.available(h):!!active?.memory.available(h);
  }
  function repeatReady(h){return !!active?.memory.repeatReady(h);}
  function confirms(h,frame,action,after){
    return mechanism==='motion'?motion.confirms(h.model,hit,action,after):
      !!active?.memory.confirms(h,frame,action,after);
  }
  function local(h){
    if(mechanism==='motion')moving.local(h);
    else active.memory.local(h);
  }
  function remember(before,after,action){
    if(paused)return;
    const row=ledger.add(before,after,action);
    if(!row){veto();return;}
    return row;
  }
  function observe(before,after,action,habit,guess,out){
    const row=remember(before,after,action);
    if(!row)return;
    if(mechanism==='ambiguous')return;
    if(mechanism==='motion'){
      const result=moving.observe(before,after,action,habit,guess,out);
      if(out.counterexample)block(before);
      return result;
    }
    if(!active){
      // An unseen frame is always answered by the independent agent. Only
      // then can we test whether it was another position of a prior object.
      const pair=moving.observe(before,after,action,undefined,undefined,{});
      if(pair){mechanism='motion';return pair;}
      if(panels.size>=sceneLimit)return;
      let id=1;
      while(panels.has(id))id++;
      const memory=fixed();
      const control=memory.observe(before,after,action,undefined,undefined,out);
      if(!control)return;
      const token={};
      row.owner=token;
      active={base:before,controls:new Set([control]),memory,id,token,dirty:true};
      panels.set(id,active);
      mechanism='fixed';
      return control;
    }
    const h=active.memory.observe(before,after,action,habit,guess,out);
    if(h){
      row.owner=active.token;
      active.controls.add(h);
      if(!out.knownCombination)active.dirty=true;
    }
    // Keep the negative template on suspension. Dropping it would let a
    // counterexample silently become a fresh scene on the next frame.
    return h;
  }
  return {lookup,observe,remember,available,repeatReady,local,counts,confirms,veto};
}
module.exports={createSceneMemory};
