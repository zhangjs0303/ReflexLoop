'use strict';

// One host, one interaction scope, one user goal. There are no context
// labels in this interface. A match must be supported by the live raster.
// Pending single observations have a separate bound: a one-off dialog
// should not eject a practiced action. No images leave this closure.
function createPixelHabits({motion,outsidePaint,maxHabits,shadowMatches,enabled,getPaint,
  onPair,retainFull=false,allowPair}){
  const pool=[],anchors=[],blocked=[];
  const multi=maxHabits>1;
  const hash=typeof module==='object'&&module.exports?require('node:crypto').createHash:null;
  // Retiring both hypotheses at a crossing is insufficient if only one
  // gets relearned later. Keep a bounded, session-only negative record.
  let saturated=false;
  function key(frame){
    if(!hash)return frame.pixels;
    return hash('sha256').update(frame.width+'x'+frame.height+'|').update(frame.pixels).digest('hex');
  }
  function rejected(frame){
    if(saturated)return true;
    if(!blocked.length)return false;
    const k=key(frame);
    return blocked.some(b=>hash?b===k:bytesEqual(b,k));
  }
  function block(frame){
    if(!multi||!frame||rejected(frame))return;
    if(blocked.length>=32||(!hash&&(blocked.length+1)*frame.pixels.length>32*1024*1024)){
      saturated=true;
      return;
    }
    blocked.push(key(frame));
  }
  const stages=['paintState','dispatchState','effectState','reviewState'];
  let serial=0,revocations=0,evictions=0,collisions=0,searches=0,comparisons=0;
  const coverage=h=>h?Math.min(...h.covered.map(s=>s.size)):0;
  const trained=h=>!!h&&h.support>=shadowMatches&&coverage(h)>=h.phases;
  const available=h=>enabled&&!saturated&&trained(h);
  const fresh=(h,r)=>h.model.positions.every(p=>Math.abs(r.x-p.x)>=r.width/2||
    Math.abs(r.y-p.y)>=r.height/2);
  const bytesEqual=(a,b)=>{
    if(a.length!==b.length)return false;
    if(typeof a.equals==='function')return a.equals(b);
    for(let i=0;i<a.length;i++)if(a[i]!==b[i])return false;
    return true;
  };
  function remove(h){
    const index=pool.indexOf(h);
    if(index<0)return;
    if(trained(h))revocations++;
    pool.splice(index,1);
  }
  function veto(h,frame){
    block(frame);
    remove(h);
    // A refused frame may be a translated version of a single observation.
    // Until paired we cannot identify which one. Invalidate all unpaired
    // observations, leaving unrelated verified models alone.
    anchors.length=0;
  }
  function touch(h){
    const index=pool.indexOf(h);
    if(index>=0){pool.splice(index,1);pool.push(h);}
  }
  function clear(){
    pool.forEach(h=>{if(trained(h))revocations++;});
    pool.length=anchors.length=blocked.length=0;saturated=false;
  }
  function counts(){
    return {storedHabits:pool.length,readyHabits:pool.filter(available).length,
      pendingHabits:anchors.length};
  }
  function stats(){
    const last=pool.at(-1);
    return {revocations,shadowMatches:last?.support??0,promoted:pool.some(available),
      sinceAudit:last?.sinceAudit??0,reviewedStates:coverage(last),
      phase:pool.some(trained)?'trained':pool.length?'shadow':anchors.length?'pairing':'empty',
      ...(multi?{...counts(),evictions,collisions,searches,comparisons,blockedFrames:blocked.length,saturated,
        habits:pool.map(h=>({id:h.id,promoted:available(h),shadowMatches:h.support,
          sinceAudit:h.sinceAudit,reviewedStates:coverage(h)}))}:{})};
  }
  function lookup(frame,out){
    if(multi&&rejected(frame)){
      out.matchedHabits=out.searches=out.comparisons=0;
      return {conflict:true};
    }
    const match=motion.matchScenes(pool.map(h=>h.model),frame);
    if(multi){
      out.matchedHabits=match.hits.length;out.searches=match.searches;
      out.comparisons=match.comparisons;
      searches+=match.searches;comparisons+=match.comparisons;
    }
    if(match.incomplete)return {incomplete:true};
    if(match.hits.length>1){
      block(frame);
      // Even a shadow rival blocks input. Quarantine the whole set so
      // that a subsequent eviction cannot turn a tie into an apparent win.
      const tied=match.hits.map(hit=>pool[hit.index]);
      tied.forEach(remove);anchors.length=0;collisions++;
      return {conflict:true};
    }
    const top=match.hits[0],habit=top&&pool[top.index];
    if(multi&&habit)out.habit=habit.id;
    return {habit,guess:top?.guess,miss:pool.length?'scene-changed':anchors.length?'pairing':'collecting'};
  }
  function admit(model){
    if(pool.length===maxHabits){
      if(retainFull)return;
      // Least recently confirmed among the still unproven entries first.
      remove(pool.find(h=>!trained(h))??pool[0]);evictions++;
    }
    const h={id:++serial,model,support:0,sinceAudit:0,
      phases:getPaint()?.patterns.length??0,covered:stages.map(()=>new Set())};
    pool.push(h);return h;
  }
  function pair(before,after,action){
    const paint=getPaint();
    // In the original one-slot mode a second nearby observation must not
    // continuously overwrite the first anchor during a slow translation.
    if(!multi&&anchors.length&&motion.nearby(anchors[0],before,after,action))return;
    let winner;
    for(const seed of anchors){
      const next=motion.infer(seed,before,after,action);
      if(!next||paint&&next.positions.some(r=>!outsidePaint(paint,r)))continue;
      // Do not break competing geometric interpretations with recency.
      if(winner&&(winner.width!==next.width||winner.height!==next.height||
        !bytesEqual(winner.off,next.off)||!bytesEqual(winner.on,next.on)||
        !bytesEqual(winner.under,next.under))){
        anchors.length=0;collisions++;
        return;
      }
      winner??=next;
    }
    if(winner){
      // Test the proposed context against ALL remembered evidence. This
      // includes clicks on the other button of an otherwise identical
      // palette and views that overlapped the new position.
      const explained=[];
      for(const s of anchors){
        const hit=motion.matchScenes([winner],s.before);
        const guess=hit.hits[0]?.guess;
        if(hit.incomplete){anchors.length=0;return;}
        if(!guess)continue;
        const copy=hash?Buffer.from(s.before.pixels):s.before.pixels.slice();
        const n=s.width*3;
        for(let j=0;j<s.height;j++)
          copy.set(s.on.subarray(n*j,n*(j+1)),3*((s.r.y+j)*s.before.width+s.r.x));
        if(!motion.confirms(winner,guess,s.click,{...s.before,pixels:copy})){
          block(s.before);
          anchors.length=0;collisions++;return;
        }
        explained.push(s);
        if(!winner.positions.some(p=>p.x===guess.r.x&&p.y===guess.r.y))
          winner.positions.push(guess.r);
      }
      if(allowPair&&!allowPair(winner))return;
      for(const s of explained)anchors.splice(anchors.indexOf(s),1);
      const result=admit(winner);
      if(result&&onPair)onPair(explained);
      return result;
    }
    if(!multi)anchors.length=0;
    const seed=motion.seed(before,after,action);
    if(!seed||(paint&&!outsidePaint(paint,seed.r)))return;
    // An identical observation adds no evidence. Keep distinct backdrops
    // even if the target has exactly the same position in each of them.
    const same=anchors.find(s=>s.before.width===before.width&&s.before.height===before.height&&
      bytesEqual(s.before.pixels,before.pixels));
    if(same){
      if(same.r.x===seed.r.x&&same.r.y===seed.r.y&&same.width===seed.width&&same.height===seed.height&&
         bytesEqual(same.on,seed.on))return;
      block(before);anchors.splice(anchors.indexOf(same),1);collisions++;return;
    }
    anchors.push(seed);
    const size=s=>s.before.pixels.length+s.off.length+s.on.length;
    while(anchors.length>(multi?2*maxHabits:1)||anchors.reduce((n,s)=>n+size(s),0)>64*1024*1024)
      anchors.shift();
  }
  function observe(before,after,action,habit,guess,out){
    if(habit&&motion.confirms(habit.model,guess,action,after)){
      const newPaint=habit.phases&&stages.some((stage,i)=>!habit.covered[i].has(out[stage]));
      if(fresh(habit,guess.r)&&!trained(habit)&&(habit.support<shadowMatches||newPaint)){
        habit.model.positions.push(guess.r);habit.support++;out.shadowAccepted=true;
        if(habit.phases)stages.forEach((stage,i)=>habit.covered[i].add(out[stage]));
      }
      habit.sinceAudit=0;touch(habit);
      return habit;
    }
    if(habit){
      block(before);
      out.counterexample=true;remove(habit);
      // A disconfirmed prediction cannot be used as its own correction.
      anchors.length=0;
      if(multi)return;
    }
    if(!multi)clearExceptAnchor();
    const h=pair(before,after,action);
    if(multi&&h)out.habit=h.id;
    return h;
  }
  function clearExceptAnchor(){if(pool.length)remove(pool[0]);}
  function local(h){h.sinceAudit++;touch(h);}
  return {lookup,observe,local,trained,available,coverage,remove,veto,clear,counts,stats};
}
if(typeof module==='object'&&module.exports)module.exports={createPixelHabits};
