'use strict';

// One authority, one copy of the current frame and a single dispatch gate.
// Neither learner is allowed to train on the other's local predictions.
function createAdaptiveMemory({controls,lists}){
  let mechanism='none',owner,blocked=false,paused=false,consecutive=0;
  const defaults=()=>({votes:0,unseenRules:0,repaired:false,previousMinimum:null,alternativeOrder:null});
  function begin(){
    owner=undefined;mechanism='none';blocked=false;lists.begin();
  }
  function veto(){
    paused=true;
    controls.veto();lists.veto();
  }
  function info(){
    return {mechanism,slot:mechanism==='list'?lists.slot():null};
  }
  function counts(){
    const a=controls.counts(),v=lists.counts();
    const {regions,candidates,minimumFields,repairs,examples,storedHabits,readyHabits,repeatHabits}=
      mechanism==='list'?v:a;
    return {adaptive:true,...info(),orderGroups:a.orderGroups,identityReady:a.identityReady,
      profiles:v.profiles,relocated:mechanism==='list'&&v.relocated,regions,candidates,
      minimumFields,repairs,examples,storedHabits,readyHabits,repeatHabits,
      suspended:paused||v.suspended||a.suspended};
  }
  function conflict(){
    mechanism='ambiguous';blocked=true;
    return {miss:'adaptive-conflict'};
  }
  function lookup(frame,out){
    Object.assign(out,defaults());
    if(paused)return {miss:'adaptive-limit'};
    const ca={},va={},c=controls.lookup(frame,ca),v=lists.lookup(frame,va);
    const a=controls.counts();
    // An undecided list is still a rival. A late self-consistency test or
    // identical coordinates cannot establish that two effects are the same.
    if(lists.ambiguous()||a.mechanism==='ambiguous'||(lists.slot()!==null&&
       (c.guess||['order-conflict','order-ambiguous','divided-vote','search-limit'].includes(c.miss))))
      return conflict();
    if(a.suspended||lists.counts().suspended)return conflict();
    if(lists.slot()!==null){
      if(v.guess&&lists.available(v.habit)&&!controls.permits(lists.rule(),frame)){
        veto();return {miss:'adaptive-limit'};
      }
      owner=lists;mechanism='list';
      Object.assign(out,va);
      return v;
    }
    owner=controls;mechanism=a.mechanism;
    Object.assign(out,ca);
    return c;
  }
  function observe(before,after,action,habit,guess,out){
    if(paused)return;
    if(blocked){
      // The verified answer is a constraint for future searches, never
      // agreement for one of the incompatible pre-action predictions.
      if(!controls.remember(before,after,action))veto();
      return;
    }
    if(owner===lists||!guess){
      // Only a verified independent action can discover a *new* list.
      // A matching list should not consume a fixed panel per row string.
      const identified=owner===lists;
      lists.observe(before,after,action,habit,guess,out);
      if(lists.counts().suspended){begin();veto();return;}
      if(identified||lists.slot()!==null){
        if(!identified){
          delete out.habit;delete out.knownCombination;
          Object.assign(out,defaults());
        }
        mechanism='list';owner=lists;
        if(!controls.remember(before,after,action)){begin();veto();return;}
      }
    }
    if(owner===controls){
      controls.observe(before,after,action,habit,guess,out);
      mechanism=controls.counts().mechanism;
      if(controls.counts().suspended&&mechanism==='none'){
        delete out.habit;delete out.knownCombination;
        begin();veto();
      }
    }
    if(out.eligible&&out.agreed)consecutive=0;
  }
  return {begin,veto,counts,info,lookup,observe,sinceAudit:()=>consecutive,
    available:h=>owner.available(h),repeatReady:h=>owner.repeatReady(h),
    confirms:(...args)=>owner.confirms(...args),
    local(h){owner.local(h);consecutive++;}};
}
module.exports={createAdaptiveMemory};
