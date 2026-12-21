'use strict';

const {performance}=require('node:perf_hooks');
const {setTimeout:sleep}=require('node:timers/promises');
const {isDeepStrictEqual:same}=require('node:util');
const {createHash}=require('node:crypto');
const {summarizeSteps}=require('./metrics.cjs');
const active=new WeakSet();
const need=(ok,code)=>{if(!ok)throw Object.assign(new Error(code),{code});};
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const integer=(n,min,max)=>Number.isSafeInteger(n)&&min<=n&&n<=max;

// Lock one skill and one host for the whole stream, including idle time.
// A deadline stops scheduling. It cannot undo input that is already in flight.
// If a host ignores cancellation, keep it quarantined until its call settles.
function createGate(){
  let busy=false;
  function idle(){need(!busy,'already-running');}
  async function exclusive(host,{signal:outer,timeoutMs},body){
    need(host&&typeof host.capture==='function'&&typeof host.act==='function','bad-host');
    need(outer===undefined||outer instanceof AbortSignal,'bad-signal');
    idle();need(!active.has(host),'already-running');
    const start=performance.now(),deadline=start+(timeoutMs??Infinity);
    const ctl=new AbortController(),signal=ctl.signal;
    let expired=false,dispatchExpired=false,pending=null;
    const cancel=()=>ctl.abort();
    function expire(){if(!signal.aborted){expired=true;cancel();}}
    const timer=timeoutMs===undefined?null:setTimeout(expire,timeoutMs);
    if(outer?.aborted)cancel();
    else outer?.addEventListener('abort',cancel,{once:true});
    const guard=()=>{
      if(performance.now()>=deadline)expire();
      signal.throwIfAborted();
    };
    // Expiring an unspent input grant interrupts the same outer race as
    // cancellation. The host lock still follows the real I/O promise.
    const expireDispatch=()=>{
      if(!signal.aborted){dispatchExpired=true;cancel();}
    };
    const reason=err=>signal.aborted?(dispatchExpired?'dispatch-expired':expired?'timeout':'aborted'):
      typeof err?.code==='string'&&/^[a-z][a-z-]{1,48}$/.test(err.code)?err.code:'host-rejected';

    // Pure decisions and reviews cannot gain access to a host from here.
    // Their late answers are discarded. Host I/O also retains the lock.
    async function call(fn,io=false){
      guard();
      let abort;
      const stop=new Promise((_,reject)=>{
        abort=()=>reject(signal.reason);
        signal.addEventListener('abort',abort,{once:true});
      });
      try{
        const task=Promise.resolve().then(()=>{guard();return fn();});
        if(io){
          const done=()=>{if(pending===barrier)pending=null;};
          const barrier=task.then(done,done);
          pending=barrier;
        }
        const result=await Promise.race([task,stop]);
        guard();
        return result;
      }finally{signal.removeEventListener('abort',abort);}
    }
    function unlock(){active.delete(host);busy=false;}
    busy=true;active.add(host);
    try{
      return await body({start,deadline,expireDispatch,signal,guard,reason,call,io:fn=>call(fn,true),pending:()=>!!pending});
    }finally{
      clearTimeout(timer);
      outer?.removeEventListener('abort',cancel);
      if(pending)pending.then(unlock);
      else unlock();
    }
  }
  return {idle,exclusive};
}

function scope(host){
  const id=host.context,key=host.sessionKey;
  need(typeof id==='string'&&id.trim()&&id.length<=1024&&
    (key===undefined||typeof key==='string'&&key.trim()&&key.length<=1024),'invalid-context');
  return digest(['choice-v1',id,key??null]);
}

function recordKeys(frame){
  const fields=frame.sources.map(f=>[f.label,f.value])
    .sort(([a],[b])=>a<b?-1:a>b?1:0);
  const schema=digest([frame.heading,frame.cue,frame.cueIdentity,frame.mode,frame.choices,fields.map(x=>x[0])]);
  return {schema,id:digest([schema,fields])};
}
function stable(host,a,b){
  return same(a,b)&&(!host.sameView||host.sameView(a,b)===true);
}

function follow(host,options,gate,describe,step,workflow){
  const {mode='local-only',maxActions,timeoutMs,signal:outer,pollMs=80,stableMs=80}=options;
  need(['local-only','hybrid'].includes(mode)&&integer(maxActions,1,128)&&
    integer(timeoutMs,1,1800000)&&integer(pollMs,5,5000)&&integer(stableMs,5,10000)&&
    typeof host?.sameView==='function','bad-follow-options');
  if(workflow)need(typeof workflow.authorize==='function'&&integer(workflow.maxSegments,1,128)&&
    integer(workflow.maxDecisions,0,128),'bad-workflow-options');
  return gate.exclusive(host,{signal:outer,timeoutMs},async job=>{
    const {guard,signal,start,io}=job,steps=[],seen=new Set();
    const segments=[],known=new Set();
    let decisions=0;
    let polls=0,waits=0,previous=null,schema,prior=null,first=0;
    function finish(status,reason){
      const totals=summarizeSteps(steps,performance.now()-start);
      if(status==='handoff'&&steps.at(-1)?.status!=='handoff')totals.handoffs++;
      return {status,reason,mode,pendingHost:job.pending(),polls,waits,steps,totals,
        ...(workflow?{segments}:{})};
    }
    try{
      guard();
      const session=scope(host);
      const check=()=>{guard();need(session===scope(host),'context-changed');};
      while(seen.size<maxActions){
        check();
        const waitingSince=performance.now();
        if(previous){
          waits++;
          if(host.waitForChange){
            await io(()=>host.waitForChange(previous,{signal,timeoutMs:Math.max(1500,pollMs)}));
          }else await sleep(pollMs,undefined,{signal});
        }else if(prior)await sleep(pollMs,undefined,{signal});
        check();
        let started=performance.now();
        polls++;
        let before=await io(()=>host.capture({signal}));
        check();
        const current=describe(before);
        const keys=recordKeys(current.frame);
        need(workflow||schema===undefined||schema===keys.schema,'task-changed');
        if(before.selected!==null){
          need(previous,'occupied');
          need(stable(host,previous,before),'selection-changed');
          previous=before;
          // A custom adapter may give a spurious immediate wakeup. Avoid
          // a tight loop that starves the UI and external cancellation.
          const rest=pollMs-(performance.now()-waitingSince);
          if(rest>0)await sleep(rest,undefined,{signal});
          continue;
        }
        previous=null;
        // Clearing the same row, rearranging choices or going back to an
        // earlier record must not trigger a second input.
        if(!workflow)need(!seen.has(keys.id),'duplicate-record');
        if(!prior||!stable(host,prior,before)){
          prior=before;first=performance.now();continue;
        }
        if(performance.now()-first<stableMs)continue;
        check();
        // Apps can briefly clear the previous selection before rendering
        // the next prompt. A stable repeat still stops the entire workflow.
        if(workflow)need(!seen.has(keys.id),'duplicate-record');
        // Only a stable *blank* screen can start a segment. No assumption
        // about page order, allowed headings, or the next step lives here.
        if(workflow&&schema!==keys.schema){
          need(segments.length<workflow.maxSegments,'segment-limit');
          const segment=segments.length+1,returning=known.has(keys.schema);
          const {heading,cue,mode:visibleMode,choices,sources}=current.frame;
          const request=structuredClone({heading,cue,mode:visibleMode.slice(0,-1),choices,
            labels:sources.map(f=>f.label).sort(),segment,returning});
          const permitted=await job.call(()=>workflow.authorize(request,{signal}));
          check();
          need(permitted===true,'segment-denied');
          // A policy check can take time. Never send the old screen to a
          // model or click with an old capability after the check returns.
          started=performance.now();polls++;
          const fresh=await io(()=>host.capture({signal}));
          check();
          need(stable(host,before,fresh)&&same(describe(fresh),current)&&
            fresh.selected===null,'segment-changed');
          before=fresh;
          known.add(keys.schema);
          segments.push({segment,returning,firstStep:steps.length+1,completed:0,local:0,slow:0});
        }
        const limited=workflow&&mode==='hybrid'&&decisions>=workflow.maxDecisions;
        // A spent decision budget still permits an independently promoted
        // rule. An audit, an unknown or a veto must stop at this boundary.
        const result=await step(host,job,{localOnly:mode==='local-only'||!!limited,
          ready:{before,started,session,receipt:frame=>{previous=frame;}}});
        if(workflow){
          decisions+=result.decisions;
          const part=segments.at(-1);
          result.segment=part.segment;
          if(result.status==='selected'){part.completed++;part[result.route]++;}
          if(limited&&result.status==='handoff'&&result.needsDecision){
            result.deferredReason=result.reason;
            result.reason='decision-limit';
          }
        }
        steps.push(result);
        if(result.status!=='selected')return finish(result.status,result.reason);
        schema=keys.schema;seen.add(keys.id);prior=null;
      }
      return finish('limit','max-actions');
    }catch(err){return finish('handoff',job.reason(err));}
  });
}
function denied(err){
  const totals=summarizeSteps([],0);
  totals.handoffs++;
  const reason=typeof err?.code==='string'&&/^[a-z][a-z-]{1,48}$/.test(err.code)?err.code:'host-rejected';
  return {status:'handoff',reason,mode:'local-only',pendingHost:false,polls:0,waits:0,steps:[],totals};
}
module.exports={createGate,scope,follow,recordKeys,denied};
