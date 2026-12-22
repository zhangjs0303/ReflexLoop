'use strict';
// Single-use, opt-in row evidence. No pixels, column names or decisions.
// A newer checkout invalidates the previous writer, even after a crash.
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {isProxy}=require('node:util/types');
const {openJournalVault,clearJournalVault}=require('./sdk.cjs');
const kind='reflexloop-choices-v1';
const need=(ok,code='invalid-choice-history')=>{
  if(!ok)throw Object.assign(Error(code),{code});
};
const fp=s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
function config(input){
  const code='invalid-choice-options';
  need(input&&!isProxy(input)&&Object.getPrototypeOf(input)===Object.prototype,code);
  const attrs=Object.getOwnPropertyDescriptors(input);
  need(['directory','domain','retainEvidence'].every(k=>Object.hasOwn(attrs,k))&&
    Reflect.ownKeys(attrs).every(k=>['directory','domain','retainEvidence','retentionMs'].includes(k)&&
      attrs[k].enumerable&&Object.hasOwn(attrs[k],'value')),code);
  const {directory,domain,retainEvidence,retentionMs=86400000}=input;
  need(typeof directory==='string'&&path.isAbsolute(directory)&&path.resolve(directory)!=='/'&&
    !directory.includes('\0')&&!directory.split('/').some(p=>p==='.'||p==='..')&&
    typeof domain==='string'&&domain.trim()===domain&&domain.length>0&&domain.length<=256&&
    !/[\p{Cc}\p{Cs}\p{Cf}]/u.test(domain)&&retainEvidence===true&&
    Number.isSafeInteger(retentionMs)&&retentionMs>=1000&&retentionMs<=2592000000,code);
  const binding=createHash('sha256').update(JSON.stringify([kind,domain,retentionMs])).digest('hex');
  return {dir:path.join(directory,'.reflexloop-choices'),binding,retentionMs};
}
function eraseChoices(input){
  const {dir,binding}=config(input);
  clearJournalVault(dir,r=>r.kind===kind&&r.binding===binding);
}
function checkout(input,scope){
  const {dir,binding,retentionMs}=config(input);
  const context=createHash('sha256').update(JSON.stringify(scope)).digest('hex');
  const generation=randomUUID(),opened=Date.now(),entries=new Map();
  let born=opened,last=opened;
  const value=(items,written)=>({kind,binding,context,generation,born,written,items});
  const owns=r=>r?.kind===kind&&r.binding===binding&&r.context===context;
  const store=openJournalVault(dir);
  try{
    const old=store.read();
    if(old){
      need(owns(old),'choice-domain-mismatch');
      need(Number.isSafeInteger(old.born)&&Number.isSafeInteger(old.written)&&
        old.born>0&&old.written>=old.born&&old.written<=opened&&Array.isArray(old.items)&&old.items.length<=8);
      if(old.items.length&&opened-old.born<retentionMs){
        born=old.born;
        for(const item of old.items){
          need(item&&fp(item.identity)&&!entries.has(item.identity)&&
            Array.isArray(item.events)&&item.events.length>0&&item.events.length<=256);
          entries.set(item.identity,item.events);
        }
      }
    }
    store.save(value([],opened));
  }finally{store.close();}
  function current(){
    const now=Date.now();
    need(now>=last&&now-born<retentionMs,'choice-history-expired');
    last=now;return now;
  }
  let saved=false;
  function save(){
    need(!saved,'choice-checkout-lost');
    const next=openJournalVault(dir);
    try{
      const old=next.read();
      need(owns(old)&&old.generation===generation&&old.items.length===0,'choice-checkout-lost');
      const items=Array.from(entries,([identity,events])=>({identity,events})).filter(x=>x.events.length);
      need(items.length>0&&items.length<=8&&items.every(x=>x.events.length<=256),'choice-not-saveable');
      next.save(value(items,current()));
      saved=true;
    }finally{next.close();}
  }
  return {entries,current,save};
}
module.exports={checkout,eraseChoices};
