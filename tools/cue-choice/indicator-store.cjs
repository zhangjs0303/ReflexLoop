'use strict';
// Optional single-use checkout. Persistent data contains two small raster
// crops, never a layout, OCR string, cursor, action, grant or page frame.
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {isProxy}=require('node:util/types');
const {openJournalVault,clearJournalVault}=require('./sdk.cjs');
const kind='reflexloop-switch-marks-v1';
const need=(ok,code='invalid-indicator-history')=>{
  if(!ok)throw Object.assign(Error(code),{code});
};
function directory(parent){
  need(typeof parent==='string'&&path.isAbsolute(parent)&&!parent.includes('\0')&&
    path.resolve(parent)!=='/'&&!parent.split('/').some(p=>p==='.'||p==='..'),'invalid-indicator-directory');
  return path.join(parent,'.reflexloop-indicators');
}
function options(input,edgeTolerance,learnFromPeers){
  const code='invalid-indicator-options';
  need(input&&!isProxy(input)&&Object.getPrototypeOf(input)===Object.prototype,code);
  const attrs=Object.getOwnPropertyDescriptors(input);
  for(const k of Reflect.ownKeys(attrs)){
    need(['directory','domain','retainCrops','retentionMs'].includes(k)&&attrs[k].enumerable&&
      Object.hasOwn(attrs[k],'value'),code);
  }
  need(['directory','domain','retainCrops'].every(k=>Object.hasOwn(attrs,k)),code);
  const domain=input.domain,retentionMs=Object.hasOwn(attrs,'retentionMs')?input.retentionMs:86400000;
  need(input.retainCrops===true&&typeof domain==='string'&&domain.trim()===domain&&
    domain.length>0&&domain.length<=256&&!/[\p{Cc}\p{Cs}]/u.test(domain)&&
    Number.isSafeInteger(retentionMs)&&retentionMs>=1000&&retentionMs<=2592000000,code);
  const binding=createHash('sha256').update(JSON.stringify([kind,domain,retentionMs,edgeTolerance,learnFromPeers])).digest('hex');
  return {dir:directory(input.directory),binding,retentionMs};
}
const integer=(v,a,b)=>Number.isSafeInteger(v)&&v>=a&&v<=b;
function geometry(s){
  const {width,height,dx,dy,outerW,outerH}=s;
  need(integer(outerW,8,192)&&integer(outerH,8,192)&&integer(width,8,128)&&integer(height,8,128)&&
    integer(dx,0,outerW-width)&&integer(dy,0,outerH-height));
  return {width,height,dx,dy,outerW,outerH};
}
function encode(shape,stateB){
  const rect=geometry(shape),{first,second}=shape;
  need(typeof stateB==='boolean'&&Buffer.isBuffer(first)&&Buffer.isBuffer(second)&&
    first.length===3*rect.width*rect.height&&second.length===first.length&&!first.equals(second));
  return {...rect,off:(stateB?first:second).toString('base64'),on:(stateB?second:first).toString('base64')};
}
function decode(record,edgeTolerance){
  need(record&&Object.keys(record).length===8);
  const rect=geometry(record),size=3*rect.width*rect.height;
  const read=s=>{
    need(typeof s==='string'&&s.length===Math.ceil(size/3)*4);
    const bytes=Buffer.from(s,'base64');
    need(bytes.length===size&&bytes.toString('base64')===s);
    return bytes;
  };
  const first=read(record.off),second=read(record.on);
  need(!first.equals(second));
  return {...rect,first,second,edgeTolerance};
}
const owns=r=>r?.kind===kind&&typeof r.binding==='string'&&/^[a-f0-9]{64}$/.test(r.binding);
function clearIndicators(parent){clearJournalVault(directory(parent),owns);}
function checkout(input,edgeTolerance,learnFromPeers){
  const {dir,binding,retentionMs}=options(input,edgeTolerance,learnFromPeers);
  const generation=randomUUID(),now=Date.now();
  let shape;
  const store=openJournalVault(dir);
  try{
    const old=store.read();
    if(old){
      need(owns(old)&&old.binding===binding,'indicator-domain-mismatch');
      need(integer(old.at,1,now)&&typeof old.generation==='string');
      if(old.template!==null&&now-old.at<retentionMs)shape=decode(old.template,edgeTolerance);
    }
    // Replace before any live use. Failure, ordinary close or a crash
    // leaves no old template to replay. Do not hold a file lock during I/O.
    store.save({kind,binding,at:now,generation,template:null});
  }finally{store.close();}
  function save(template){
    const next=openJournalVault(dir);
    try{
      const claim=next.read(),at=Date.now();
      need(owns(claim)&&claim.binding===binding&&claim.generation===generation&&
        claim.template===null&&at>=now,'indicator-checkout-lost');
      next.save({kind,binding,generation,at,template});
    }finally{next.close();}
  }
  return {shape,save};
}
module.exports={checkout,encode,clearIndicators};
