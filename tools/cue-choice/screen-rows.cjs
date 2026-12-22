'use strict';
// A read-only source window supplies a complete table. The independent
// destination is still a normal, exclusive, reversible Watch pilot.
const {isPromise}=require('node:util/types');
const {performance}=require('node:perf_hooks');
const {createSheetReader}=require('./sheet-reader.cjs');
const {createRowHabit,createRowLibrary}=require('./row-habit.cjs');
const {textKey}=require('./switch-map.cjs');
const need=(ok,code='invalid-screen-rows')=>{if(!ok)throw Object.assign(Error(code),{code});};
const elapsed=start=>performance.now()-start;
const failure=e=>typeof e?.code==='string'&&/^[a-z][a-z-]{1,48}$/.test(e.code)?e.code:'sheet-unavailable';
function createScreenRows({pilot,revision,decide,approve,capture,recognize,columns,reuseCells=false,reuseParts=false,parallelViews=false,retainChoices=false,choiceStore}={}){
  need(typeof retainChoices==='boolean'&&typeof parallelViews==='boolean'&&typeof pilot?.runPlanned==='function'&&typeof capture==='function');
  const reader=createSheetReader({columns,recognize,reuseCells,reuseParts});
  let busy=false,closed=false,quarantined=false,lease,visit;
  const target={runPlanned(options){
    const {start,dispatch,timeout,checkSource}=lease;
    lease.pilotOffsetMs=elapsed(start);
    const spent=Math.ceil(lease.pilotOffsetMs);
    need(spent<dispatch,'dispatch-expired');
    return pilot.runPlanned({...options,checkSource,visitTicket:lease.ticket,earlyLayout:parallelViews,
      parallelReview:parallelViews,dispatchWithinMs:dispatch-spent,timeoutMs:timeout-spent});
  }};
  const habit=(retainChoices?createRowLibrary:createRowHabit)({pilot:target,revision,decide,approve},choiceStore);
  // The host calls this once after authorized navigation. No goal or
  // source is available to the destination observer. Do not await the
  // whole observation before submitting a request.
  function beginVisit({signal,maxFrames=12,timeoutMs=3000,readLayout=false}={}){
    need(typeof readLayout==='boolean'&&(!readLayout||parallelViews));
    need(!closed&&!busy&&!quarantined&&!visit&&typeof pilot.observeVisit==='function','visit-unavailable');
    need((signal===undefined||signal instanceof AbortSignal)&&Number.isSafeInteger(maxFrames)&&
      maxFrames>=1&&maxFrames<=24&&Number.isSafeInteger(timeoutMs)&&timeoutMs>=1&&timeoutMs<=10000);
    const until=new AbortController(),cancel=new AbortController();
    const stop=()=>cancel.abort();
    if(signal?.aborted)stop();
    else signal?.addEventListener('abort',stop,{once:true});
    const slot=visit={start:performance.now(),until,cancel,signal};
    async function observe(){
      try{
        return await pilot.observeVisit({until:until.signal,signal:cancel.signal,maxFrames,timeoutMs,readLayout});
      }catch(e){return {status:'handoff',reason:failure(e)};}
      finally{signal?.removeEventListener('abort',stop);}
    }
    slot.done=observe();
    return slot.done.then(({ticket,...stats})=>Object.freeze(stats));
  }
  async function cancelVisit(){
    need(!busy&&!!visit,'visit-unavailable');
    busy=true;
    try{
      visit.until.abort();
      const {ticket,...stats}=await visit.done;
      if(stats.pendingHost||stats.status==='inspect')quarantined=true;
      return Object.freeze(stats);
    }finally{visit=undefined;busy=false;}
  }
  async function run({instruction,on,reuseChoice=false,allowLocal=false,signal,
    timeoutMs=30000,dispatchWithinMs=timeoutMs}={}){
    need(!closed&&!busy&&!quarantined,'screen-rows-unavailable');
    need(typeof on==='boolean'&&typeof reuseChoice==='boolean'&&typeof allowLocal==='boolean'&&
      (signal===undefined||signal instanceof AbortSignal)&&Number.isSafeInteger(timeoutMs)&&
      timeoutMs>0&&timeoutMs<=1800000&&Number.isSafeInteger(dispatchWithinMs)&&
      dispatchWithinMs>0&&dispatchWithinMs<=timeoutMs);
    textKey(instruction);
    busy=true;
    const start=performance.now(),ctl=new AbortController(),slot=visit;
    visit=undefined;
    let observation,ticket;
    let sourceCaptureMs=0,parseMs=0,sourceStartMs;
    let pending=false,expired=false,scans=0,initialMs,readStats,version,raw;
    const abort=()=>ctl.abort();
    const timer=setTimeout(()=>{expired=true;abort();},dispatchWithinMs);
    if(signal?.aborted)abort();
    else signal?.addEventListener('abort',abort,{once:true});
    function valid(){
      ctl.signal.throwIfAborted();
      need(elapsed(start)<dispatchWithinMs,'dispatch-expired');
      const r=revision();
      if(isPromise(r)){r.catch(()=>{});need(false,'goal-version-unavailable');}
      need(Number.isSafeInteger(r)&&r>=0,'goal-version-unavailable');
      version??=r;need(r===version,'goal-version-changed');
    }
    async function get({signal}){
      signal.throwIfAborted();scans++;
      const at=performance.now();
      const png=await capture(Object.freeze({signal}));
      sourceCaptureMs+=elapsed(at);
      signal.throwIfAborted();
      need(Buffer.isBuffer(png)&&!(png.buffer instanceof SharedArrayBuffer)&&
        png.length>=45&&png.length<=8388608,'sheet-capture');
      return Buffer.from(png);
    }
    const checkSource=async opts=>(await get(opts)).equals(raw);
    function stopReading(){
      clearTimeout(timer);
      signal?.removeEventListener('abort',abort);
    }
    async function read(opts){
      valid();sourceStartMs=elapsed(start);
      raw=await get(opts);
      valid();
      const at=performance.now();
      const frame=await reader.read(raw,opts);
      parseMs=elapsed(at);
      valid();
      need(await checkSource(opts),'goal-source-changed');
      valid();
      return frame;
    }
    let frame,readError;
    async function loadRows({signal:inner}){
      if(inner.aborted)abort();
      else inner.addEventListener('abort',abort,{once:true});
      pending=true;
      try{
        frame=await read({signal:ctl.signal});
        valid();initialMs=elapsed(start);readStats=frame.stats;
        return frame.rows;
      }catch(e){
        if(!inner.aborted)readError=expired?'dispatch-expired':failure(e);
        throw e;
      }finally{
        pending=false;inner.removeEventListener('abort',abort);
      }
    }
    function report(r){
      const wallMs=elapsed(start);
      const leadIn=slot?Object.freeze({...observation,leadMs:start-slot.start,
        totalMs:start-slot.start+wallMs}):undefined;
      return Object.freeze({...r,...(leadIn?{leadIn}:{}),sheet:Object.freeze({parallelViews,captures:scans,sourceCaptureMs,parseMs,
        pilotOffsetMs:lease?.pilotOffsetMs,sourceStartMs,initialMs:initialMs??elapsed(start),
        ...readStats}),wallMs});
    }
    try{
      if(slot){
        // Capture the task generation immediately. Any unfinished capture
        // counts against the caller's dispatch budget; skip the next pause.
        slot.until.abort();
        const stop=()=>slot.cancel.abort();
        if(ctl.signal.aborted)stop();
        else ctl.signal.addEventListener('abort',stop,{once:true});
        let invalid;
        try{valid();}catch(e){invalid=e;stop();}
        const out=await slot.done;
        ctl.signal.removeEventListener('abort',stop);
        observation={samples:out.samples??0,elapsedMs:out.elapsedMs??0,captureMs:out.captureMs??0,layoutMs:out.layoutMs??0,
          joinMs:elapsed(start)};
        pending=!!out.pendingHost;
        if(out.status==='inspect'||pending){
          quarantined=true;
          return report({status:'inspect',reason:expired?'dispatch-expired':out.reason,pendingHost:pending,
            dispatched:false,route:'none'});
        }
        if(invalid)throw invalid;
        need(!slot.signal?.aborted,'visit-aborted');
        need(['observed','empty'].includes(out.status),out.reason||'visit-unavailable');
        ticket=out.ticket;
      }
      valid();
      const task={revision:version,instruction,on};
      if(!parallelViews){
        const cancel=new Promise((_,reject)=>ctl.signal.addEventListener('abort',()=>reject(ctl.signal.reason),{once:true}));
        pending=true;
        frame=await Promise.race([read({signal:ctl.signal}).finally(()=>{pending=false;}),cancel]);
        stopReading();valid();
        initialMs=elapsed(start);readStats=frame.stats;task.rows=frame.rows;
      }
      lease={start,dispatch:dispatchWithinMs,timeout:timeoutMs,checkSource,ticket};
      let r=await habit.run({task,...(parallelViews?{loadRows}:{}),reuseChoice,allowLocal,signal});
      if(pending){
        abort();
        r={...r,status:'inspect',pendingHost:true};
      }
      if(readError&&r.reason==='goal-planner-failed')r={...r,reason:readError};
      if(r.status==='inspect'||r.pendingHost)quarantined=true;
      if(r.choice.accepted)frame.accept();
      else reader.clear();
      return report(r);
    }catch(e){
      reader.clear();
      quarantined=pending||!!lease;
      // Any exception after entering an input-capable adapter is uncertain.
      const reason=signal?.aborted?'aborted':expired?'dispatch-expired':failure(e);
      return report({status:quarantined?'inspect':'handoff',reason,pendingHost:pending,
        dispatched:lease?null:false,route:'none'});
    }finally{if(pending)abort();stopReading();busy=false;lease=undefined;}
  }
  function close(){need(!busy&&!visit,'screen-rows-busy');closed=true;reader.close();habit.close();}
  return Object.freeze({run,beginVisit,cancelVisit,counts:habit.counts,close});
}
module.exports={createScreenRows};
