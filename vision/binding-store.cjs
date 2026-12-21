'use strict';

// Optional, same-account habit storage. The existing private journal provides
// exclusion and sealing. Only a checked caption binding can act. An
// additional opt-in keeps comparison tags and incomplete candidates.
const path=require('node:path');
const {openJournalVault,clearJournalVault}=require('./vault.cjs');
const KIND='reflexloop-binding-v1';
function need(ok,code='invalid-binding-history'){
  if(!ok)throw Object.assign(Error(code),{code});
}
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function directory(dir){
  need(typeof dir==='string'&&path.isAbsolute(dir)&&!dir.includes('\0')&&
    !dir.split('/').some(k=>k==='.'||k==='..')&&path.resolve(dir)!=='/','binding-directory');
  return path.join(dir,'.reflexloop-binding');
}
function clearStoredBinding(memoryDir){
  clearJournalVault(directory(memoryDir),obj=>obj.kind===KIND&&digest(obj.binding));
}

function useStore(raw,make,{fields,valid,hash,num,prepare}){
  const options=fields(raw,['scope','memoryDir','policyId','retainRule','preserveCaptions',
    'shadowMatches','auditEvery','retentionMs','retainProgress','profileLimit']);
  const multi=Object.hasOwn(options,'profileLimit'),limit=options.profileLimit;
  const {scope,memoryDir,policyId,retainRule,preserveCaptions,shadowMatches=2,auditEvery=8,
    retentionMs=86400000,retainProgress=false}=options;
  need(retainRule===true&&preserveCaptions===true&&valid(scope,1024)&&valid(policyId,256)&&
    typeof retainProgress==='boolean'&&num(retentionMs,1000,2592000000)&&num(shadowMatches,2,16)&&
    num(auditEvery,2,64)&&(!multi||retainProgress&&num(limit,2,8)),'binding-store-options');
  const settings={shadowMatches,auditEvery};
  // Preserve the rule-only profile byte for byte. Older readers must not
  // silently load or overwrite an opted-in learning session.
  const identity=[KIND,scope,policyId,retentionMs,shadowMatches,auditEvery];
  if(retainProgress)identity.push('progress-v1');
  if(multi)identity.push('profiles-v1',limit);
  const binding=hash(identity);
  const integer=(v,min)=>num(v,min,Number.MAX_SAFE_INTEGER);
  const now=()=>{const t=Date.now();need(integer(t,1),'binding-clock');return t;};
  let floor=0,locked=false,born=now(),written=born;
  let worker,busy=false,closed=false,dirty=false,retired=false;
  const store=openJournalVault(directory(memoryDir));
  const expired=at=>at<written||at<born||at-born>=retentionMs;
  const init=(rule,progress=null,prior=null)=>{
    worker?.dispose();
    if(multi)return require('./binding-profiles.cjs').createProfiles({
      settings,make,scope,floor,locked,limit,prepare,need,checkEvidence,prior});
    return make(settings,{scope,floor,locked,rule,retainProgress,progress});
  };
  function reset(at){
    // Expiry erases predictive evidence, never a stop or a version floor.
    born=written=at;worker=init(null);retired=true;
  }
  function record(block,at){
    const base={kind:KIND,binding,floor,locked:block,born,written:at};
    if(multi)return {...base,...(block?{profiles:[],audits:0}:worker.save())};
    return {...base,
      rule:block?null:worker.checkpoint(),
      ...(retainProgress?{progress:block?null:worker.partial()}:{})};
  }
  function idle(){
    need(!closed,'binding-store-closed');need(!busy,'already-running');
  }
  function checkEvidence(raw,version,blocked){
    const data=fields(raw,['rule','progress']);
    need(Object.hasOwn(data,'progress')===retainProgress);
    if(retainProgress&&data.progress!==null)
      need(!blocked&&data.rule===null&&data.progress&&typeof data.progress==='object');
    if(data.rule!==null){
      const r=fields(data.rule,['schema','caption','count','audits']);
      need(!blocked&&digest(r.schema)&&digest(r.caption)&&
        num(r.count,shadowMatches+2,128)&&version>=r.count&&num(r.audits,0,auditEvery-1));
    }
    return data;
  }
  function check(raw){
    const data=fields(raw,['kind','binding','floor','locked','born','written','rule','progress','profiles','audits']);
    need(data.kind===KIND&&integer(data.floor,0)&&typeof data.locked==='boolean'&&
      integer(data.born,1)&&integer(data.written,data.born));
    need(data.binding===binding,'binding-policy-mismatch');
    const {kind,binding:identity,floor,locked,born,written,...payload}=data;
    if(multi)need(!Object.hasOwn(data,'rule')&&!Object.hasOwn(data,'progress'));
    else checkEvidence(payload,floor,locked);
    return data;
  }
  try{
    const rawPrior=store.read();
    const prior=rawPrior===null?null:check(rawPrior);
    if(prior)({floor,locked,born,written}=prior);
    const at=now();
    if(expired(at))reset(at);
    else worker=init(prior?.rule,prior?.progress,prior);
    function snapshot(){
      if(multi)return Object.freeze({versionFloor:floor,locked,profiles:worker.summary()});
      const {examples,checks,candidates}=worker.stats(),restored=!!worker.checkpoint();
      return Object.freeze({restored,versionFloor:floor,locked,examples,
        ...(retainProgress?{collecting:!restored&&examples>0,checks,candidates}:{})});
    }
    const resume=snapshot();
    function readySlots(){idle();return locked||expired(now())?[]:worker.readySlots();}
    function ruleReady(){
      if(multi)return readySlots().length>0;
      idle();return !locked&&!expired(now())&&worker.checkpoint()!==null;
    }
    const report=result=>multi?{...result,profiles:worker.size(),readySlots:worker.readySlots()}:result;

    async function run(raw){
      idle();busy=true;
      try{
        const req={...fields(raw,['scope','version','before','perform','tryLocal'])};
        need(req.scope===scope,'binding-scope-mismatch');
        need(integer(req.version,1)&&typeof req.perform==='function'&&
          (req.tryLocal===undefined||typeof req.tryLocal==='function'),'invalid-binding-turn');
        const at=now();
        if(expired(at))reset(at);
        if(locked||req.version<=floor)return report(await worker.run(req));
        // Persist an unresolved marker before releasing the first input
        // capability. Only a clean close can make a rule available again.
        if(!dirty){
          try{store.save(record(true,at));dirty=true;}
          catch(error){locked=true;worker=init(null);throw error;}
        }
        floor=req.version;
        let result;
        try{
          const local=req.tryLocal;
          if(local)req.tryLocal=request=>{
            need(!expired(now()),'binding-expired');
            return local(request);
          };
          result=await worker.run(req);
          const ended=now();
          if(result.locked||result.suspended){
            locked=true;worker=init(null);
          }
          if(expired(ended)){
            reset(ended);
            if(multi&&result.routing==='new')result.slot=null;
          }
          written=ended;
          return report(result);
        }catch(error){
          locked=true;worker=init(null);throw error;
        }
      }finally{busy=false;}
    }
    function finish(abort){
      if(closed)return;
      idle();closed=true;
      try{
        const at=now();
        if(expired(at))reset(at);
        if(abort||dirty||retired)store.save(record(abort||locked,at));
      }finally{worker?.dispose();worker=null;store.close();}
    }
    return Object.freeze({resume,run,close:()=>finish(false),abort:()=>finish(true),
      ...(retainProgress?{ruleReady}:{}),...(multi?{readySlots}:{})});
  }catch(error){worker?.dispose();store.close();throw error;}
}
// The session constructor remains enclosed in bindings.cjs. No record
// deserializer is part of the public API.
module.exports={openStoredBinding:require('./bindings.cjs').openStoredBinding,clearStoredBinding};
Object.defineProperty(module.exports,'useStore',{value:useStore});
