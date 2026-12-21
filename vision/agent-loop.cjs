'use strict';

// Wrap an existing independently verified agent turn. The slow callback
// owns the entire interaction. It never receives the prediction, the
// routing reason, or a request to verify the result of a local action.
const {isProxy}=require('node:util/types');
const {performance}=require('node:perf_hooks');
const {rgbPlane}=require('./highlight.cjs');
const {compileBound}=require('./pixel-bound.cjs');
const {createFactorMemory}=require('./pixel-factors.cjs');
const motion=require('./pixel-motion.cjs');
const {createSceneMemory}=require('./agent-scenes.cjs');
const {createOrderMemory}=require('./agent-order.cjs');
const {createAutoMemory,compileContrast}=require('./agent-auto.cjs');
const need=(ok,reason='invalid-receipt')=>{if(!ok)throw Error(reason);};
const int=(x,min,max)=>Number.isSafeInteger(x)&&min<=x&&x<=max;
function plain(obj){
  need(obj&&typeof obj==='object'&&!isProxy(obj)&&Object.getPrototypeOf(obj)===Object.prototype);
  const fields=Object.getOwnPropertyDescriptors(obj),keys=Reflect.ownKeys(fields);
  need(keys.every(k=>typeof k==='string'&&fields[k].enumerable&&Object.hasOwn(fields[k],'value')));
  return Object.fromEntries(keys.map(k=>[k,fields[k].value]));
}
function image(bytes){
  need(!isProxy(bytes)&&Buffer.isBuffer(bytes)&&bytes.length<=8388608);
  return rgbPlane(bytes);
}
function createRecordedLoop({factorLimit=12,shadowMatches=2,auditEvery=8,sceneLimit=1,reorder=false,auto=false,
  visualMatch=false,visualProfiles,adaptive=false,direct=false,bindings=false,memory:storage}={},journal,earlyLists=false){
  need(int(factorLimit,1,12)&&int(shadowMatches,2,16)&&int(auditEvery,2,64)&&
    int(sceneLimit,1,4)&&typeof reorder==='boolean'&&(!reorder||sceneLimit===1)&&
    typeof auto==='boolean'&&(!auto||(!reorder&&sceneLimit===1))&&
    typeof visualMatch==='boolean'&&(!visualMatch||(!auto&&!reorder&&sceneLimit===1&&factorLimit===12))&&
    (visualProfiles===undefined||visualMatch&&int(visualProfiles,1,4))&&
    typeof adaptive==='boolean'&&(!adaptive||(!auto&&!reorder&&!visualMatch&&sceneLimit===1&&factorLimit===12))&&
    typeof direct==='boolean'&&(!direct||(!journal&&storage===undefined&&bindings===false&&
      !adaptive&&!auto&&!reorder&&!visualMatch&&sceneLimit===1&&factorLimit===12&&
      shadowMatches===2&&auditEvery===8)),
    'invalid-options');
  // Retain only the revision floor and unresolved state when a scope
  // leaves the foreground. Its images and all inference credits retire.
  const revisions=new Map();
  let busy=false,scope,last,locked,memory,totals;
  function reset(id){
    scope=id;
    const previous=revisions.get(id);
    last=previous?.last??0;locked=previous?.locked??false;
    totals={agentCalls:0,localCalls:0,agentCompleted:0,localCompleted:0,audits:0};
    // The direct control retains the same revision and safety gates. It
    // never constructs a learner, even on a scope change or explicit reset.
    if(direct)return;
    const fixed=()=>createFactorMemory({limit:factorLimit,compileBound:auto||adaptive?compileContrast:compileBound,
      motion,shadowMatches,enabled:true,checkRepeats:true,adapt:auto||adaptive});
    memory=adaptive?require('./agent-adaptive.cjs').createAdaptiveMemory({
      controls:createAutoMemory({fixed,motion,shadowMatches}),
      lists:require('./visual-match.cjs').createVisualMatch({motion,shadowMatches:earlyLists?1:shadowMatches,visualProfiles:4,allowFlat:true})
    }):visualMatch?require('./visual-match.cjs').createVisualMatch({motion,shadowMatches,visualProfiles}):
      auto?createAutoMemory({fixed,motion,shadowMatches}):reorder?createOrderMemory({motion,shadowMatches}):
      sceneLimit===1?fixed():createSceneMemory({sceneLimit,fixed,motion,shadowMatches});
  }
  if(journal)revisions.set(journal.scope,{last:journal.floor,locked:journal.locked});
  reset(journal?.scope);
  function forget(){need(!busy,'already-running');revisions.clear();reset();}
  function discardViews(){need(!busy,'already-running');reset();}
  function stats(){
    return direct?{...totals,direct:true,locked}:{...totals,...memory.counts(),locked,factorLimit};
  }
  async function run(request){
    need(!busy,'already-running');
    busy=true;
    const start=performance.now();
    let route='none',reason='invalid-request',callbackMs=0;
    const out={shadowAccepted:false,repeatAccepted:false,counterexample:false,
      eligible:false,audit:false,agreed:null};
    const finish=(status,why=reason)=>({status,route,reason:why,...out,...stats(),
      elapsedMs:performance.now()-start,callbackMs});
    function quarantine(){
      if((visualProfiles||adaptive)&&route!=='local')memory.begin();
      if(adaptive&&route!=='local'){delete out.habit;delete out.knownCombination;}
      locked=true;
      if(!direct)memory.veto();
    }
    try{
      if(visualProfiles||adaptive)memory.begin();
      const req=plain(request);
      const {scope:id,version,before,perform,tryLocal}=req;
      need(Object.keys(req).every(k=>['scope','version','before','perform','tryLocal'].includes(k))&&
        typeof id==='string'&&id.length<=1024&&id.trim()&&!/[\uD800-\uDFFF]/u.test(id)&&
        int(version,1,Number.MAX_SAFE_INTEGER)&&typeof perform==='function'&&
        (tryLocal===undefined||(!direct&&typeof tryLocal==='function')));
      if(id!==scope){
        if(!revisions.has(id)&&revisions.size>=128){
          reset();locked=true;return finish('handoff','scope-limit');
        }
        reset(id);
      }
      if(locked)return finish('handoff','needs-reset');
      if(version<=last)return finish('handoff','stale-version');
      last=version;
      reason='invalid-image';
      need(!isProxy(before)&&Buffer.isBuffer(before)&&before.length<=8388608);
      const pinned=Buffer.from(before);
      const frame=image(pinned);
      // Read only from the independent history here. Keep it sealed until
      // perform has returned and the entire receipt is checked.
      const {guess,habit,miss}=direct?{miss:'direct'}:memory.lookup(frame,out);
      const repeat=out.knownCombination===true&&memory.repeatReady(habit);
      out.eligible=!!guess&&(memory.available(habit)||repeat);
      out.audit=out.eligible&&(habit.sinceAudit>=auditEvery-1||
        (!!visualProfiles||adaptive)&&memory.sinceAudit()>=auditEvery-1);
      const local=out.eligible&&!out.audit&&!!tryLocal;
      const predicted=guess&&{...guess.action};
      reason=out.audit?'audit':local?(repeat?'repeat':'promoted'):
        out.eligible?'observe':guess?'shadow':miss??'collecting';
      if(out.audit)totals.audits++;
      route=local?'local':'agent';
      if(local)totals.localCalls++;else totals.agentCalls++;
      const sent=performance.now();
      let response;
      try{
        // The host must compare version, pixels, current focus and authority
        // under an exclusive lock at dispatch, then verify the result.
        response=local?await tryLocal({version,before:pinned,action:{...predicted},
          ...(adaptive?memory.info():visualProfiles?{slot:memory.slot()}:{})}):
          await perform();
      }finally{callbackMs=performance.now()-sent;}
      const receipt=plain(response);
      const action=local?predicted:plain(receipt.action??{});
      if(!local&&action.op==='stop'&&Object.keys(action).length===1&&Object.keys(receipt).length===1){
        quarantine();return finish('stopped','agent-deferred');
      }
      if(receipt.verified!==true){
        quarantine();return finish('inspect','unverified');
      }
      need(Object.keys(receipt).length===(local?2:3)&&Object.hasOwn(receipt,'after')&&
        Object.hasOwn(receipt,'verified')&&
        (local||Object.hasOwn(receipt,'action'))&&Object.keys(action).length===3&&
        action.op==='click'&&int(action.x,0,frame.width-1)&&int(action.y,0,frame.height-1));
      const after=image(receipt.after);
      need(frame.width===after.width&&frame.height===after.height&&!frame.pixels.equals(after.pixels));
      const ticket=local&&adaptive&&memory.info().mechanism==='list'?
        require('./selection-proof.cjs').take(response):undefined;
      const matched=guess?memory.confirms(habit,frame,action,after,ticket):null;
      if(local){
        if(!matched){quarantine();return finish('inspect','unexpected-effect');}
        memory.local(habit);
        totals.localCompleted++;
      }else{
        out.agreed=matched;
        if(!direct)memory.observe(frame,after,action,habit,guess,out);
        totals.agentCompleted++;
      }
      const result=finish('selected');
      if(journal)journal.record({version,frame,after,action,result});
      return result;
    }catch{
      // A callback may already have clicked. No automatic retry, fallback
      // or second callback, even when the host throws or returns bad data.
      quarantine();
      return route==='none'?finish('handoff',reason):finish('inspect','uncertain-action');
    }finally{
      if(scope!==undefined)revisions.set(scope,{last,locked});
      busy=false;
    }
  }
  return Object.freeze({run,stats,forget,discardViews});
}
function createAgentLoop(options){return createRecordedLoop(options);}
module.exports={createAgentLoop};
Object.defineProperty(module.exports,'createRecordedLoop',{value:(options,journal)=>createRecordedLoop(options,journal)});
// Only a reversible named preview with a mandatory independent postcondition
// may relax the list threshold. Control, scene and order learners keep two.
Object.defineProperty(module.exports,'createPreviewLoop',{value:({auditEvery})=>
  createRecordedLoop({adaptive:true,auditEvery},undefined,true)});
