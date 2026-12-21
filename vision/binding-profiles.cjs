'use strict';

// Private router inside one stored scope. A key is derived from all visible
// standalone instructions and the set of attached captions. The caller
// cannot supply a slot, attach a rule, or reuse a one-turn capability.
function createProfiles({settings,make,scope,floor,locked,limit,prepare,need,checkEvidence,prior}){
  const entries=[];
  let audits=prior?.audits??0;
  const makeOne=(e={})=>make(settings,{
    scope,locked,floor,rule:e.rule,progress:e.progress,retainProgress:true,
    profileRouter:true,auditDue:()=>audits>=settings.auditEvery-1
  });
  function dispose(){
    for(const e of entries)e.engine.dispose();
    entries.length=0;
  }
  try{
    if(prior){
      need(Array.isArray(prior.profiles)&&prior.profiles.length<=limit&&
        (!locked||prior.profiles.length===0)&&
        Number.isSafeInteger(prior.audits)&&audits>=0&&audits<settings.auditEvery);
      let total=0;
      for(const record of prior.profiles){
        const evidence=checkEvidence(record,floor,false);
        const schema=evidence.rule?.schema??evidence.progress?.geometry?.schema;
        need(typeof schema==='string'&&!entries.some(e=>e.schema===schema));
        const engine=makeOne(evidence);
        entries.push({schema,engine});
        total+=engine.stats().examples;
      }
      need(total<=floor&&(!audits||entries.some(e=>e.engine.checkpoint())));
    }
  }catch(error){dispose();throw error;}
  function readySlots(){
    return entries.flatMap(({engine},i)=>engine.checkpoint()?[i]:[]);
  }
  function summary(){
    return Object.freeze(entries.map(({engine})=>{
      const {examples,checks,candidates}=engine.stats();
      const restored=!!engine.checkpoint();
      return Object.freeze({restored,examples,collecting:!restored,checks,candidates});
    }));
  }
  function save(){
    const profiles=entries.map(({schema,engine})=>{
      const rule=engine.checkpoint(),progress=engine.partial();
      need((rule?.schema??progress?.geometry?.schema)===schema);
      return {rule,progress};
    });
    return {profiles,audits};
  }
  async function run(req){
    // Use an empty session for blocked or unrouteable turns. It never
    // receives local authority, nor can its provisional evidence survive.
    const stale=locked||req.version<=floor;
    let prepared;
    if(!stale){
      try{prepared=prepare(req.before);}catch{/* invalid image below */}
    }
    const schema=prepared?.schema;
    const index=schema?entries.findIndex(e=>e.schema===schema):-1;
    let slot=index<0?null:index;
    const routing=stale||!prepared?'none':!schema?'unavailable':
      slot!==null?'existing':entries.length>=limit?'capacity':'new';
    const engine=entries[index]?.engine??makeOne();
    if(!stale)floor=req.version;
    const tryLocal=slot===null||!req.tryLocal?undefined:
      request=>req.tryLocal({...request,slot});
    let keep=slot!==null;
    try{
      const result=await engine.run({...req,before:prepared?.pinned,tryLocal},prepared);
      if(!stale&&!result.locked&&!result.suspended&&result.status==='selected'){
        if(routing==='new'){
          need(result.route==='agent'&&engine.partial()?.geometry?.schema===schema);
          slot=entries.length;
          entries.push({schema,engine});
          keep=true;
        }
        // Switching screens must not buy another burst of unchecked clicks.
        // An unrelated slow turn does not pay the audit debt.
        if(result.route==='local')audits++;
        else if(result.eligible&&result.agreed===true)audits=0;
      }
      return {...result,slot,routing};
    }finally{if(!keep)engine.dispose();}
  }
  return {dispose,run,save,readySlots,summary,size:()=>entries.length};
}
module.exports={createProfiles};
