'use strict';
// Per-session, private predictions. Only the owner may supply a record,
// after independently verifying the action and its effect. A plan carries
// neither authorization nor a reusable location.
const {isProxy}=require('node:util/types');
function check(ok,code){
  if(!ok)throw Object.assign(Error(code),{code});
}
const label=t=>typeof t==='string'&&t.length>0&&t.length<=256&&t.trim()===t&&
  !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(t);
function settings(options){
  const error='invalid-variant-options';
  check(options&&!isProxy(options)&&Object.getPrototypeOf(options)===Object.prototype,error);
  const config={shadowMatches:2,auditEvery:8};
  for(const k of Reflect.ownKeys(options)){
    const d=Object.getOwnPropertyDescriptor(options,k);
    check(Object.hasOwn(config,k)&&d.enumerable&&Object.hasOwn(d,'value')&&
      Number.isInteger(d.value)&&d.value>=2&&d.value<=(k==='auditEvery'?64:16),error);
    config[k]=d.value;
  }
  return config;
}
function createVariantMemory(options={}){
  const {shadowMatches,auditEvery}=settings(options);
  // A null entry is a permanent contradiction until explicit reset. It
  // still takes a slot, so fresh keys cannot evict the evidence against it.
  const entries=new Map();
  let pending=null,locked=false;
  function plan(key,allowLocal){
    check(!locked,'variant-needs-reset');
    check(!pending,'variant-pending');
    check(typeof key==='string'&&key.length>0&&typeof allowLocal==='boolean','invalid-variant-request');
    const row=entries.get(key);
    let mode;
    if(row===undefined)mode=entries.size>=64?'capacity':'learn';
    else if(row===null)mode='conflict';
    else if(row.matches<shadowMatches)mode='shadow';
    else if(!allowLocal)mode='observe';
    else mode=row.uses>=auditEvery-1?'audit':'local';
    const token=Object.freeze({mode,prediction:row?.text??null});
    pending={key,token};
    return token;
  }
  function record(token,text,route){
    check(pending&&token===pending.token,'stale-variant-plan');
    const {key}=pending;
    pending=null;
    const mode=token.mode;
    if(!label(text)||(mode==='local'?route!=='local'||text!==token.prediction:route!=='agent')){
      // A malformed completion for the live operation cannot be retried.
      locked=true;
      check(false,'invalid-variant-receipt');
    }
    let shadowAccepted=false,counterexample=false,ready=false;
    if(mode==='learn'){
      entries.set(key,{text,matches:0,uses:0});
    }else if(mode!=='capacity'&&mode!=='conflict'){
      const row=entries.get(key);
      if(mode==='local'){
        row.uses++;
        ready=true;
      }else if(row.text!==text){
        entries.set(key,null);
        counterexample=true;
      }else{
        row.uses=0;
        if(mode==='shadow'){row.matches++;shadowAccepted=true;}
        ready=row.matches===shadowMatches;
      }
    }
    return Object.freeze({shadowAccepted,counterexample,ready});
  }
  function counts(){
    let active=0,conflicts=0;
    for(const row of entries.values()){
      if(row===null)conflicts++;
      else if(row.matches===shadowMatches)active++;
    }
    return Object.freeze({entries:entries.size,conflicts,active});
  }
  function reset(){pending=null;locked=false;entries.clear();}
  return Object.freeze({plan,record,counts,reset});
}
module.exports={createVariantMemory};
