'use strict';

// Per connection, not per application. Only durations, counts and closed
// status enums leave this module. No callback arguments or event history.
const {performance}=require('node:perf_hooks');
const parts=['captureMs','decisionMs','actMs','reviewMs','localCheckMs','outcomeMs','receiptMs'];
const calls={decisionMs:'decisions',reviewMs:'reviews',localCheckMs:'localChecks',outcomeMs:'outcomeChecks'};
const keys=[...parts,...Object.values(calls),'otherMs'];
const zero=()=>Object.fromEntries(keys.map(k=>[k,0]));
function createMeter(now=()=>performance.now()){
  const open=now(),totals={...zero(),setupMs:0,closeMs:0,activeMs:0,turns:0,
    selected:0,localCompleted:0,attempts:0,unsettled:0};
  let current;
  function begin(start){
    if(current)throw Error('overlapping-turn');
    current={start,values:zero(),dispatchMs:null};
  }
  async function phase(key,fn){
    const t=current;
    if(!t||t.phase||!parts.includes(key))throw Error('invalid-phase');
    const at=now();
    if(key==='actMs')t.dispatchMs=at-t.start;
    if(calls[key])t.values[calls[key]]++;
    t.phase={key,at};
    try{return await fn();}
    finally{
      // A pending callback can outlive the deadline. Never edit an emitted
      // snapshot and never apply that old duration to a later turn.
      if(current===t){
        t.values[key]+=now()-at;
        t.phase=undefined;
      }
    }
  }
  function finish(result){
    const {start,values,phase,dispatchMs}=current;
    current=undefined;
    const {route,status,attempted,pendingHost,elapsedMs}=result;
    if(phase)values[phase.key]+=Math.max(0,start+elapsedMs-phase.at);
    values.otherMs=Math.max(0,elapsedMs-parts.reduce((n,k)=>n+values[k],0));
    const timing=Object.freeze({elapsedMs,...values,dispatchMs,route,status,attempted,pendingHost});
    totals.turns++;
    totals.selected+=Number(status==='selected');
    totals.localCompleted+=Number(status==='selected'&&route==='local');
    totals.attempts+=Number(attempted);
    totals.unsettled+=Number(pendingHost);
    totals.activeMs+=elapsedMs;
    for(const k of keys)totals[k]+=timing[k];
    return {...result,timing};
  }
  function expose(driver){
    totals.setupMs=now()-open;
    let done=false;
    const close=choice=>()=>{
      const start=now();
      driver[choice]();
      if(!done){totals.closeMs=now()-start;done=true;}
    };
    return {timing:()=>Object.freeze({...totals}),
      ...(driver.close?{close:close('close'),abort:close('abort')}:{})};
  }
  return {begin,phase,finish,expose};
}
module.exports={createMeter};
