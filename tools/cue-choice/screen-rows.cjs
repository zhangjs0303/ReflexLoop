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
function createScreenRows({pilot,revision,decide,approve,capture,recognize,columns,reuseCells=false}={}){
  need(typeof pilot?.runPlanned==='function'&&typeof capture==='function');
  const reader=createSheetReader({columns,recognize,reuseCells});
  let busy=false,closed=false,quarantined=false,lease;
  const target={runPlanned(options){
    const {start,dispatch,timeout,checkSource}=lease;
    const spent=Math.ceil(elapsed(start));
    need(spent<dispatch,'dispatch-expired');
    return pilot.runPlanned({...options,checkSource,dispatchWithinMs:dispatch-spent,timeoutMs:timeout-spent});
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
      const png=await capture(Object.freeze({signal}));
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
    async function read(){
      valid();
      const opts={signal:ctl.signal};
      raw=await get(opts);
      valid();
      const frame=await reader.read(raw,opts);
      valid();
      need(await checkSource(opts),'goal-source-changed');
      valid();
      return frame;
    }
    function report(r){
      return Object.freeze({...r,sheet:Object.freeze({captures:scans,initialMs:initialMs??elapsed(start),
        ...readStats}),wallMs:elapsed(start)});
    }
    try{
      valid();
      const cancel=new Promise((_,reject)=>ctl.signal.addEventListener('abort',()=>reject(ctl.signal.reason),{once:true}));
      pending=true;
      const frame=await Promise.race([read().finally(()=>{pending=false;}),cancel]);
      stopReading();valid();
      initialMs=elapsed(start);readStats=frame.stats;
      lease={start,dispatch:dispatchWithinMs,timeout:timeoutMs,checkSource};
      const r=await habit.run({task:{revision:version,instruction,on,rows:frame.rows},
        reuseChoice,allowLocal,signal});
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
    }finally{stopReading();busy=false;lease=undefined;}
  }
  function close(){need(!busy,'screen-rows-busy');closed=true;reader.close();habit.close();}
  return Object.freeze({run,counts:habit.counts,close});
}
module.exports={createScreenRows};
