'use strict';
// A single owner checks out a local record before any use. Only the
// validated journal is restored. No file paths come from page content.
const path=require('node:path');
const {isProxy}=require('node:util/types');
const {createHash}=require('node:crypto');
const {openJournalVault,clearJournalVault}=require('../sdk.cjs');
const kind='reflexloop-draft-votes-v1';
const need=(ok,code='draft-invalid-history')=>{if(!ok)throw Object.assign(Error(code),{code});};
const fp=s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
const integer=(x,lo,hi)=>Number.isSafeInteger(x)&&x>=lo&&x<=hi;
const maxEvents=256;
function config(options){
  const code='draft-store-options';
  need(options&&!isProxy(options)&&Object.getPrototypeOf(options)===Object.prototype,code);
  const attrs=Object.getOwnPropertyDescriptors(options);
  need(['directory','domain','retainEvidence'].every(k=>Object.hasOwn(attrs,k))&&
    Reflect.ownKeys(attrs).every(k=>['directory','domain','retainEvidence','retentionMs'].includes(k)&&
    attrs[k].enumerable&&Object.hasOwn(attrs[k],'value')),code);
  const {directory,domain,retainEvidence,retentionMs=86400000}=options;
  need(typeof directory==='string'&&path.isAbsolute(directory)&&!directory.includes('\0')&&
    path.resolve(directory)!=='/'&&!directory.split('/').some(p=>p==='.'||p==='..')&&
    typeof domain==='string'&&domain.trim()===domain&&domain.length>0&&domain.length<=256&&
    !/[\p{Cc}\p{Cs}\p{Cf}]/u.test(domain)&&retainEvidence===true&&integer(retentionMs,1000,2592000000),code);
  const binding=createHash('sha256').update(JSON.stringify([kind,domain,retentionMs])).digest('hex');
  return {dir:path.join(directory,'.reflexloop-draft'),binding,retentionMs};
}
function eraseStoredDraftMemory(options){
  const {dir,binding}=config(options);
  clearJournalVault(dir,x=>x.kind===kind&&x.binding===binding);
}
function checkout(options,capacity){
  const {dir,binding,retentionMs}=config(options);
  const store=openJournalVault(dir);
  let born=Date.now(),written=born,last=born,blocked=false,items=[];
  function value(at,blocked,items){
    return {kind,binding,born,written:at,blocked,items};
  }
  function current(){
    const at=Date.now();
    need(at>=last&&at>=written&&at>=born&&at-born<retentionMs,'draft-history-expired');
    last=at;return at;
  }
  try{
    const old=store.read();
    if(old!==null){
      need(old.kind===kind&&old.binding===binding,'draft-domain-mismatch');
      need(Object.keys(old).length===6&&integer(old.born,1,Number.MAX_SAFE_INTEGER)&&
        integer(old.written,old.born,Number.MAX_SAFE_INTEGER)&&typeof old.blocked==='boolean'&&
        Array.isArray(old.items)&&old.items.length<=capacity&&(!old.blocked||!old.items.length));
      blocked=old.blocked;
      if(old.written<=last&&last-old.born<retentionMs){
        born=old.born;written=old.written;
        const keys=new Set(),surfaces=new Map();
        for(const item of old.items){
          need(item&&Object.keys(item).length===4&&fp(item.key)&&!keys.has(item.key)&&fp(item.page)&&fp(item.shape));
          need(!surfaces.has(item.page)||surfaces.get(item.page)===item.shape);
          keys.add(item.key);surfaces.set(item.page,item.shape);
          const j=item.journal;
          need(j&&Object.keys(j).length===2&&fp(j.identity)&&Array.isArray(j.events)&&
            j.events.length>0&&j.events.length<=maxEvents);
        }
        items=old.items;
      }
    }
    // Leave a review marker if the owner cannot finish the checkout.
    store.save(value(current(),true,[]));
  }catch(e){store.close();throw e;}
  return {items,blocked,current,maxEvents,
    finish(locked,records){
      try{
        const at=current();
        store.save(value(at,locked,locked?[]:records));
      }finally{store.close();}
    },
    discard(){store.close();}
  };
}
module.exports={checkout,eraseStoredDraftMemory};
