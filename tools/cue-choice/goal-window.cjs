'use strict';
// Only the upstream planner can name a goal. Observation happens on the
// host under the existing lock. The planner gets no window, pixels or grant.
const {performance}=require('node:perf_hooks');
const {isPromise,isProxy}=require('node:util/types');
const {textKey}=require('./switch-map.cjs');
const need=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
function goalWindow({decide,revision,overlap},job){
  const now=()=>performance.now()-job.start;
  const control=new AbortController();
  const cancel=()=>control.abort();
  job.signal.addEventListener('abort',cancel,{once:true});
  let epoch,decision,start,end,scanStart,scanEnd,failed,finished=false,delivered=false;
  function check(){
    let value;
    try{value=revision();}catch{need(false,'goal-version-unavailable');}
    if(isPromise(value)){value.catch(()=>{});need(false,'goal-version-unavailable');}
    need(Number.isSafeInteger(value)&&value>=0,'goal-version-unavailable');
    epoch??=value;
    need(epoch===value,'goal-version-changed');
    need(!failed,failed);
  }
  // Freeze the intent generation while acquiring the lease, before
  // job.io schedules its first microtask. A change in that gap is stale.
  if(!job.signal.aborted){
    try{check();}catch(e){failed=e.code||'goal-version-unavailable';}
  }
  function begin(){
    start=now();
    decision=job.call(async()=>{
      check();
      const reply=await decide(Object.freeze({signal:control.signal}));
      if(finished||control.signal.aborted)return;
      if(!reply||typeof reply!=='object'||isProxy(reply)||Object.getPrototypeOf(reply)!==Object.prototype)
        return;
      const props=Object.getOwnPropertyDescriptors(reply);
      if(Reflect.ownKeys(props).length!==2||!props.text?.enumerable||!props.on?.enumerable||
         typeof props.text.value!=='string'||typeof props.on.value!=='boolean')return;
      const text=props.text.value;
      try{textKey(text);}catch{return;}
      return Object.freeze({text,on:props.on.value});
    }).then(goal=>{
      if(!finished){end=now();if(!goal)failed='goal-declined';}
      return goal;
    },()=>{if(!finished){end=now();failed='goal-planner-failed';}});
  }
  async function receive(){
    const value=await decision;
    job.guard();check();
    need(value,'goal-declined');
    delivered=true;
    return value;
  }
  function close(){
    finished=true;
    job.signal.removeEventListener('abort',cancel);
    const stop=now();
    if(end===undefined)cancel();
    const left=start??stop,right=end??stop,a=scanStart??stop,b=scanEnd??stop;
    return Object.freeze({overlap,delivered,plannerSettled:end!==undefined,scanFinished:scanEnd!==undefined,
      plannerStartMs:left,plannerEndMs:right,scanStartMs:a,scanEndMs:b,
      overlapMs:Math.max(0,Math.min(right,b)-Math.max(left,a))});
  }
  return {begin,receive,check,close,startScan(){scanStart=now();},endScan(){scanEnd=now();}};
}
module.exports={goalWindow};
