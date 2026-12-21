'use strict';
// Consume a bounded stream of notifications on ONE exclusive host. An event
// carries neither a screenshot nor a choice. Never forward it to the agent.
const {performance}=require('node:perf_hooks');
const {isProxy}=require('node:util/types');
const {scope:hostKey}=require('./stream.cjs');
const text=s=>typeof s==='string'&&s.trim()===s&&s.length>0&&s.length<=1024&&
  !/[\x00-\x1f\x7f\uD800-\uDFFF]/u.test(s);
const positive=(n,max)=>Number.isSafeInteger(n)&&n>=1&&n<=max;
function ticket(raw){
  if(!raw||typeof raw!=='object'||isProxy(raw)||Object.getPrototypeOf(raw)!==Object.prototype)return;
  const props=Object.getOwnPropertyDescriptors(raw);
  if(Reflect.ownKeys(props).length!==3||
    !['id','version','allowLocal'].every(k=>props[k]?.enumerable&&Object.hasOwn(props[k],'value')))return;
  const {id,version,allowLocal}=raw;
  if(!text(id)||!(text(version)||Number.isSafeInteger(version)&&version>=0)||typeof allowLocal!=='boolean')return;
  return {id,version,allowLocal};
}
function follow({host,gate,step,split,allowed,blocked,onPending,lastVersion},
  {scope,next,maxSteps,timeoutMs,signal}={}){
  if(!text(scope)||typeof next!=='function'||!positive(maxSteps,1024)||!positive(timeoutMs,1800000))
    throw Error('invalid-follow-options');
  return gate.exclusive(host,{signal,timeoutMs},async job=>{
    const ids=new Set(),versions=new Set(),steps=[];
    let waitMs=0,activeMs=0,attempts=0,selected=0,localCompleted=0;
    function finish(status,reason){
      const elapsedMs=performance.now()-job.start;
      return Object.freeze({status,reason,steps:Object.freeze(steps),attempts,selected,localCompleted,
        pendingHost:job.pending(),elapsedMs,activeMs,waitMs,betweenMs:Math.max(0,elapsedMs-activeMs)});
    }
    try{
      job.guard();
      const key=hostKey(host);
      const guard=()=>{
        job.guard();
        if(host.reversibleSurface!==true||hostKey(host)!==key)throw Error('context-changed');
      };
      const prior=lastVersion(key);
      if(prior!==undefined)versions.add(prior);
      while(steps.length<maxSteps){
        guard();
        const reason=blocked(key,scope);
        if(reason)return finish('handoff',reason);
        let raw;
        const started=performance.now();
        try{
          // next() may perform host I/O. Do not relinquish the host while
          // that I/O could still arrive after cancellation.
          raw=await job.io(()=>next({signal:job.signal}));
        }finally{waitMs+=performance.now()-started;}
        guard();
        if(raw===null)return finish('done','source-ended');
        const entry=split?split(raw):undefined;
        const event=ticket(split?entry?.notice:raw);
        if(!event||!allowed(event.allowLocal))return finish('handoff','invalid-ready');
        if(ids.has(event.id))return finish('handoff','duplicate-ready');
        if(versions.has(event.version))return finish('handoff','stale-version');
        ids.add(event.id);
        const turn=await step({...job,start:performance.now()},scope,event.allowLocal,{event,versions,key},entry?.goal);
        steps.push(turn);activeMs+=turn.elapsedMs;attempts+=Number(turn.attempted);
        if(turn.status!=='selected')return finish(turn.status,turn.reason);
        selected++;
        if(turn.route==='local')localCompleted++;
        const after=lastVersion(key);
        if(after===undefined||versions.has(after))return finish('inspect','reused-effect');
        versions.add(after);
        guard();
      }
      // A bound is not evidence that the source has ended. No speculative
      // next() here: a read can itself advance an external producer.
      return finish('limit','step-limit');
    }catch(e){
      if(job.pending())onPending();
      return finish('handoff',job.signal.aborted?job.reason(e):'source-changed');
    }
  });
}
module.exports={follow};
