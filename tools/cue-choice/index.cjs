'use strict';
// Carry a transient, previously visible cue through exactly one transition.
// A turn has no key events, navigation, retries, or permission to touch the
// cue. Hosts authorize a bounded selection surface and retain the input lock.
const {isProxy,isPromise}=require('node:util/types');
const {performance}=require('node:perf_hooks');
const {createHash}=require('node:crypto');
const {rgbPlane,encodePlane,createGate,scope:identity,createAgentLoop,armDispatch}=require('./sdk.cjs');

function need(ok,code='bad-cue-request'){
  if(!ok)throw Object.assign(Error(code),{code});
}
const isolate=b=>{const bytes=Buffer.alloc(b.length);bytes.set(b);return bytes;};
const between=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
const text=s=>typeof s==='string'&&s.length<=1000&&s.trim().length>0&&!/[\x00\uD800-\uDFFF]/u.test(s);
const key=parts=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
function data(obj,allowed){
  need(obj&&typeof obj==='object'&&!isProxy(obj)&&Object.getPrototypeOf(obj)===Object.prototype);
  const props=Object.getOwnPropertyDescriptors(obj),out=Object.create(null);
  for(const k of Reflect.ownKeys(props)){
    const d=props[k];need(allowed.includes(k)&&d.enumerable&&Object.hasOwn(d,'value'));
    out[k]=d.value;
  }
  return out;
}
function point(raw,w,h){
  const a=data(raw,['op','x','y']);
  if(a.op==='stop'&&Object.keys(a).length===1)return null;
  need(a.op==='click'&&between(a.x,0,w-1)&&between(a.y,0,h-1),'invalid-current-point');
  return {op:'click',x:a.x,y:a.y};
}
function pin(source){
  need(source&&!isProxy(source)&&Buffer.isBuffer(source.png)&&!isProxy(source.png)&&
    between(source.png.length,45,8388608)&&between(source.version,1,Number.MAX_SAFE_INTEGER),'invalid-frame');
  return {version:source.version,png:Buffer.from(source.png)};
}
function same(a,b){
  need(a?.version===b.version&&Buffer.isBuffer(a.png)&&b.png.equals(a.png),'frame-changed');
}
function stack(cue,current){
  const width=current.width,height=cue.height+current.height;
  need(cue.width===width&&height<=8192&&width*height<=4194304,'incompatible-frames');
  const {png}=encodePlane({width,height,pixels:Buffer.concat([cue.pixels,current.pixels])});
  need(png.length<=8388608,'pair-too-large');
  return png;
}
const {createGrounding}=require('./targets.cjs');
function createCueRouter(config){
  const c=data(config,['host','decide','checkOutcome','direct','auditEvery','shadowMatches','readTargets','pauseLocal']);
  const {host,decide,checkOutcome,readTargets,pauseLocal,direct=false,auditEvery=8,shadowMatches=2}=c;
  const guarded=Object.hasOwn(c,'pauseLocal');
  need(!guarded||typeof pauseLocal==='function'&&!isProxy(pauseLocal),'invalid-pause-hook');
  const named=Object.hasOwn(c,'readTargets');
  need(!named||typeof readTargets==='function'&&!isProxy(readTargets),'invalid-target-reader');
  need(host?.guardedInput===true&&host.reversibleSurface===true&&text(host.sessionKey)&&
    [host.capture,host.next,host.act,decide,checkOutcome].every(f=>typeof f==='function')&&
    typeof direct==='boolean'&&between(shadowMatches,2,16)&&between(auditEvery,2,64)&&
    !(direct&&(Object.hasOwn(c,'shadowMatches')||Object.hasOwn(c,'auditEvery'))),'invalid-cue-config');
  const owner=identity(host),gate=createGate(),bank=new Map();
  const totals={decisions:0,outcomeChecks:0,completed:0,localCompleted:0,evictions:0};
  if(named)totals.targetReads=0;
  let blocked=false,floor=0;
  function forget(){
    // The host must resolve any uncertain effect before this explicit reset.
    // A reset never makes an already spent capture valid again.
    gate.idle();bank.clear();blocked=false;
  }
  function memory(id){
    let worker=bank.get(id);
    if(worker)bank.delete(id);
    else{
      worker=createAgentLoop(direct?{direct:true}:{visualMatch:true,shadowMatches,auditEvery});
      if(bank.size>=4){bank.delete(bank.keys().next().value);totals.evictions++;}
    }
    bank.set(id,worker);return worker;
  }
  function consume(shot){
    need(shot.version>floor,'stale-version');floor=shot.version;
  }
  function run(request){
    const {scope,goal,allowLocal=false,timeoutMs=60000,dispatchWithinMs=timeoutMs,signal}=
      data(request,['scope','goal','allowLocal','timeoutMs','dispatchWithinMs','signal']);
    need(text(scope)&&text(goal)&&typeof allowLocal==='boolean'&&!(direct&&allowLocal)&&
      between(timeoutMs,1,1800000)&&between(dispatchWithinMs,1,timeoutMs));
    // Only use the intrinsic AbortSignal methods. Do not let an instance
    // override re-enter the gate while the initial subscription is pending.
    if(signal!==undefined){
      need(!isProxy(signal)&&Object.getPrototypeOf(signal)===AbortSignal.prototype&&
        !['addEventListener','removeEventListener','aborted','reason','throwIfAborted']
          .some(k=>Object.hasOwn(signal,k)),'bad-signal');
    }
    return gate.exclusive(host,{timeoutMs,signal},async job=>{
      const win=armDispatch(job,dispatchWithinMs);
      let route='none',reason,crossed=false,attempted=false,dispatched=false,decisionMs=0,outcomeMs=0,turn;
      let pausedLocal=false;
      function guard(){
        win.guard();
        need(host.guardedInput===true&&host.reversibleSurface===true&&text(host.sessionKey)&&
          identity(host)===owner,'authority-changed');
      }
      const targeter=named?createGrounding({readTargets,guard,signal:job.signal,counts:totals}):null;
      const read=()=>host.capture({signal:job.signal});
      async function operation(){
        guard();
        const earlier=await read();
        guard();
        const cue=pin(earlier);
        consume(cue);
        const first=rgbPlane(cue.png);
        guard();
        crossed=true;
        const current=await host.next(earlier,{signal:job.signal});
        guard();same(earlier,cue);
        const before=pin(current);consume(before);
        need(before.version===cue.version+1,'missing-transition');
        const list=rgbPlane(before.png),{width,height}=list;
        need(first.height!==height||first.width!==width||!first.pixels.equals(list.pixels),'unchanged-view');
        const joined=stack(first,list);
        const id=key([owner,scope,goal,width,first.height,height]);
        guard();
        if(guarded&&!direct){
          // The optional veto only removes a capability. A divergent turn
          // has its own direct worker and must not teach or evict any habit.
          const snapshot=Object.freeze({version:before.version,png:isolate(before.png)});
          const pause=pauseLocal(snapshot);
          if(isPromise(pause))Promise.prototype.then.call(pause,undefined,()=>{});
          need(typeof pause==='boolean'&&snapshot.png.equals(before.png),'invalid-pause-decision');
          pausedLocal=pause;
          guard();same(current,before);
        }
        const worker=pausedLocal?createAgentLoop({direct:true}):memory(id);
        // A proposed point is expressed only in the live viewport. The
        // virtual image is internal; it never expands the authorized area.
        async function press(proposal){
          guard();
          const chosen=targeter?await targeter.locate(before,width,height,proposal):null;
          const action=chosen?chosen.action:proposal;
          guard();
          const live=await read();
          guard();same(current,before);same(live,before);
          if(chosen){
            await chosen.recheck();
            guard();same(current,before);same(live,before);
          }
          Object.freeze(action);
          attempted=true;
          const receipt=await win.dispatch(commit=>host.act(live,action,{
            signal:job.signal,commit:()=>{
              const granted=commit();dispatched=true;return granted;
            }
          }),()=>{same(live,before);same(current,before);guard();});
          guard();
          const after=pin(receipt);consume(after);
          const final=rgbPlane(after.png);
          need(final.width===width&&final.height===height&&!final.pixels.equals(list.pixels),'unexpected-effect');
          const effect=stack(first,final);
          guard();
          const start=performance.now();
          let accepted;
          totals.outcomeChecks++;
          try{
            const view=Object.freeze({cue:isolate(cue.png),before:isolate(before.png),
              after:isolate(after.png),action,goal,signal:job.signal,...(chosen?{target:chosen.target}:{})});
            const result=checkOutcome(view);
            accepted=isPromise(result)?await result:result;
            need(cue.png.equals(view.cue)&&before.png.equals(view.before)&&after.png.equals(view.after),
              'outcome-rejected');
          }finally{outcomeMs=performance.now()-start;}
          guard();
          need(accepted===true,'outcome-rejected');
          const verified=await read();
          guard();same(receipt,after);same(verified,after);
          return {proof:{after:effect,verified:true},action};
        }
        async function protect(fn){
          try{return await fn();}
          catch(e){
            const code=e?.code;
            reason=code==='cue-targets-rejected'?targeter?.stats().status:['invalid-current-point','bad-cue-request','authority-changed','frame-changed',
              'stale-version','invalid-frame','unexpected-effect','outcome-rejected','bad-png',
              'point-not-permitted','incompatible-frames','pair-too-large'].includes(code)?code:'operation-interrupted';
            throw e;
          }
        }
        const result=await worker.run({scope:id,version:before.version,before:joined,
          perform:()=>protect(async()=>{
            route='agent';
            const top=encodePlane(first).png,bottom=encodePlane(list).png;
            const view=Object.freeze({cue:isolate(top),png:isolate(bottom),goal,width,height});
            guard();
            const start=performance.now();totals.decisions++;
            let answer;
            try{
              const result=decide(view,{signal:job.signal});
              answer=isPromise(result)?await result:result;
              need(view.cue.equals(top)&&view.png.equals(bottom),'frame-changed');
            }
            finally{decisionMs=performance.now()-start;}
            guard();
            const proposal=targeter?targeter.parse(answer):point(answer,width,height);
            if(!proposal)return {action:{op:'stop'}};
            const {proof,action}=await press(proposal);
            return {...proof,action:{...action,y:first.height+action.y}};
          }),
          tryLocal:!allowLocal||pausedLocal?undefined:({action})=>protect(async()=>{
            route='local';guard();
            const sent=await press(point({...action,y:action.y-first.height},width,height));
            return sent.proof;
          })});
        guard();
        return result;
      }
      try{
        if(blocked)turn={status:'handoff',reason:'needs-reset'};
        else{
          turn=await job.io(operation);
          if(turn.status!=='selected'||turn.locked)blocked=true;
          if(turn.status==='selected'){
            totals.completed++;totals.localCompleted+=Number(route==='local');
          }
        }
      }catch(error){
        if(crossed||attempted||job.pending())blocked=true;
        turn={status:attempted?'inspect':'handoff',reason:job.reason(error)};
        if(job.signal.aborted)reason=undefined;
      }
      const dispatch=win.close();
      return Object.freeze({...turn,route,reason:reason??turn.reason,attempted,dispatched,dispatch,
        ...(guarded?{pausedLocal}:{}),
        ...(targeter?{grounding:targeter.stats()}:{}),pendingHost:job.pending(),decisionMs,outcomeMs,elapsedMs:performance.now()-job.start});
    });
  }
  return Object.freeze({run,forget,counts:()=>Object.freeze({...totals,blocked,contexts:bank.size})});
}
module.exports={createCueRouter};
