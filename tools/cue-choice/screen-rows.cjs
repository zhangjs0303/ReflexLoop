'use strict';
// A read-only source window supplies a complete table. The independent
// destination is still a normal, exclusive, reversible Watch pilot.
const {isPromise}=require('node:util/types');
const {performance}=require('node:perf_hooks');
const {createSheetReader}=require('./sheet-reader.cjs');
const {createRowHabit}=require('./row-habit.cjs');
const {textKey}=require('./switch-map.cjs');
const need=(ok,code='invalid-screen-rows')=>{if(!ok)throw Object.assign(Error(code),{code});};
const elapsed=start=>performance.now()-start;
const failure=e=>typeof e?.code==='string'&&/^[a-z][a-z-]{1,48}$/.test(e.code)?e.code:'sheet-unavailable';
function createScreenRows({pilot,revision,decide,approve,capture,recognize,columns,reuseCells=false,parallelViews=false}={}){
  need(typeof parallelViews==='boolean'&&typeof pilot?.runPlanned==='function'&&typeof capture==='function');
  const reader=createSheetReader({columns,recognize,reuseCells});
  let busy=false,closed=false,quarantined=false,lease;
  const target={runPlanned(options){
    const {start,dispatch,timeout,checkSource}=lease;
    lease.pilotOffsetMs=elapsed(start);
    const spent=Math.ceil(lease.pilotOffsetMs);
    need(spent<dispatch,'dispatch-expired');
    return pilot.runPlanned({...options,checkSource,earlyLayout:parallelViews,dispatchWithinMs:dispatch-spent,timeoutMs:timeout-spent});
  }};
  const habit=createRowHabit({pilot:target,revision,decide,approve});
  async function run({instruction,on,reuseChoice=false,allowLocal=false,signal,
    timeoutMs=30000,dispatchWithinMs=timeoutMs}={}){
    need(!closed&&!busy&&!quarantined,'screen-rows-unavailable');
    need(typeof on==='boolean'&&typeof reuseChoice==='boolean'&&typeof allowLocal==='boolean'&&
      (signal===undefined||signal instanceof AbortSignal)&&Number.isSafeInteger(timeoutMs)&&
      timeoutMs>0&&timeoutMs<=1800000&&Number.isSafeInteger(dispatchWithinMs)&&
      dispatchWithinMs>0&&dispatchWithinMs<=timeoutMs);
    textKey(instruction);
    busy=true;
    const start=performance.now(),ctl=new AbortController();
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
      return Object.freeze({...r,sheet:Object.freeze({parallelViews,captures:scans,sourceCaptureMs,parseMs,
        pilotOffsetMs:lease?.pilotOffsetMs,sourceStartMs,initialMs:initialMs??elapsed(start),
        ...readStats}),wallMs:elapsed(start)});
    }
    try{
      valid();
      const task={revision:version,instruction,on};
      if(!parallelViews){
        const cancel=new Promise((_,reject)=>ctl.signal.addEventListener('abort',()=>reject(ctl.signal.reason),{once:true}));
        pending=true;
        frame=await Promise.race([read({signal:ctl.signal}).finally(()=>{pending=false;}),cancel]);
        stopReading();valid();
        initialMs=elapsed(start);readStats=frame.stats;task.rows=frame.rows;
      }
      lease={start,dispatch:dispatchWithinMs,timeout:timeoutMs,checkSource};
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
  function close(){need(!busy,'screen-rows-busy');closed=true;reader.close();habit.close();}
  return Object.freeze({run,counts:habit.counts,close});
}
module.exports={createScreenRows};
