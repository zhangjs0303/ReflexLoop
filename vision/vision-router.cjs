'use strict';
// Goals come from the trusted host. Do not infer a goal from the image,
// concatenate data into a goal, or let one goal train another.
const {createHash}=require('node:crypto');
const {createAgentLoop}=require('./agent-loop.cjs');
const {isProxy}=require('node:util/types');
const validGoal=s=>typeof s==='string'&&s.trim().length>0&&s.length<=1000&&!/[\uD800-\uDFFF\x00]/u.test(s);
function split(raw){
  if(!raw||typeof raw!=='object'||isProxy(raw)||Object.getPrototypeOf(raw)!==Object.prototype)return;
  const p=Object.getOwnPropertyDescriptors(raw);
  if(Reflect.ownKeys(p).length===2&&['goal','notice'].every(k=>p[k]?.enumerable&&Object.hasOwn(p[k],'value'))&&
     validGoal(p.goal.value))return {goal:p.goal.value,notice:p.notice.value};
}
function options(config){
  // A review policy controls whether another model call is allowed. Take it
  // from explicit own data properties, never from a prototype or getter.
  const invalid=()=>{throw Error('invalid-router-options');};
  if(!config||typeof config!=='object'||isProxy(config))invalid();
  const props=Object.getOwnPropertyDescriptors(config);
  const tuning=['capacity','minAgentMs','shadowMatches','auditEvery'];
  const allowed=['host','vision','checkOutcome','verifyLocal','measure','review','direct',...tuning];
  if(Reflect.ownKeys(props).some(k=>!allowed.includes(k)||!props[k].enumerable||
      !Object.hasOwn(props[k],'value')))invalid();
  const settings=Object.assign(Object.create(null),config);
  const {capacity=2,minAgentMs=0,checkOutcome,verifyLocal,shadowMatches=2,auditEvery=8,
    review,direct=false}=settings;
  const agentReview=review==='agent';
  if((review!==undefined&&!agentReview)||typeof direct!=='boolean'||
    (direct&&(!agentReview||tuning.some(k=>Object.hasOwn(settings,k))))||
    (checkOutcome!==undefined&&typeof checkOutcome!=='function')||
    (agentReview?Object.hasOwn(settings,'verifyLocal'):
      typeof checkOutcome!=='function'||typeof verifyLocal!=='function')||
    !Number.isInteger(capacity)||capacity<1||capacity>4||
    !Number.isFinite(minAgentMs)||minAgentMs<0||minAgentMs>1800000||
    !Number.isInteger(shadowMatches)||shadowMatches<2||shadowMatches>16||
    !Number.isInteger(auditEvery)||auditEvery<2||auditEvery>64)invalid();
  return {settings,policy:{capacity,minAgentMs,shadowMatches,auditEvery,agentReview,direct}};
}
const capBytes=16*1024*1024;
function createGoalMemory({capacity,minAgentMs,shadowMatches,auditEvery,agentWait,direct,locate,listShadowMatches}){
  if(direct){
    // Same host lock, single-use versions, action and reviewer, no learner
    // or seed buffers. Every goal uses the direct path.
    const loop=createAgentLoop({direct:true});
    const empty=Object.freeze({capacity:0,activeGoals:0,waitingGoals:0,retainedSeedBytes:0,
      promotions:0,evictions:0,bypassed:0});
    return {run:loop.run,discardViews:loop.discardViews,routing:()=>empty};
  }
  const recent=new Map(),active=new Map();
  let bytes=0,promotions=0,evictions=0,bypassed=0;
  function routing(){
    return Object.freeze({capacity,activeGoals:active.size,waitingGoals:recent.size,
      retainedSeedBytes:bytes,promotions,evictions,bypassed});
  }
  function discardViews(){
    active.clear();recent.clear();bytes=promotions=evictions=bypassed=0;
  }
  function remove(id){
    const saved=recent.get(id);
    recent.delete(id);bytes-=saved.before.length+saved.after.length;
    return saved;
  }
  async function run(request,goal){
    if(!validGoal(goal))throw Error('invalid-goal');
    const id=createHash('sha256').update(goal).digest('hex');
    let worker=active.get(id);
    if(!worker&&!recent.has(id)){
      // Retain one independent example only after successful full review.
      // The first occurrence performs no learning or search.
      const direct=createAgentLoop({direct:true});
      let receipt;
      const result=await direct.run({...request,tryLocal:undefined,
        perform:async()=>receipt=await request.perform()});
      if(result.status==='selected'){
        const n=request.before.length+receipt.after.length;
        if(n>capBytes||agentWait()<minAgentMs){bypassed++;return result;}
        while(recent.size>=8||bytes+n>capBytes)remove(recent.keys().next().value);
        recent.set(id,{version:request.version,before:Buffer.from(request.before),
          action:{...receipt.action},after:Buffer.from(receipt.after)});
        bytes+=n;
      }
      return result;
    }
    if(!worker){
      const {version,before,action,after}=remove(id);
      worker=locate&&listShadowMatches===1?
        require('./agent-loop.cjs').createPreviewLoop({auditEvery}):
        createAgentLoop({adaptive:true,shadowMatches,auditEvery});
      // Rebuild from the real receipt exactly once. No live callbacks and
      // no shadow credit for predicting an example after the fact.
      const first=await worker.run({scope:request.scope,version,before,
        perform:()=>({action,after,verified:true})});
      if(first.status!=='selected'||first.route!=='agent'||first.shadowAccepted)
        throw Error('invalid-first-receipt');
      if(active.size>=capacity){
        active.delete(active.keys().next().value);
        evictions++;
      }
      promotions++;
    }
    active.delete(id);active.set(id,worker);
    return worker.run(request);
  }
  return {run,routing,discardViews};
}
module.exports={validGoal,split,options,createGoalMemory};
