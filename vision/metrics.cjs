'use strict';

const phases=['captureMs','decisionMs','planMs','actMs','reviewMs','localCheckMs','receiptMs'];
function requireMetric(ok){
  if(!ok)throw new TypeError('invalid-step-metrics');
}
function ms(value){
  requireMetric(Number.isFinite(value)&&value>=0);
  return value;
}

// All timings are in milliseconds. Steps are serialized. Their phase totals
// describe parts of stepMs, not costs to add to elapsedMs. dispatchMs is a
// timestamp offset and compilation can overlap steps, so neither is summed.
function summarizeSteps(steps,elapsedMs){
  requireMetric(Array.isArray(steps));
  const out={steps:steps.length,attempted:0,completed:0,localCompleted:0,slowCompleted:0,
    decisions:0,reviews:0,handoffs:0,checkSelections:0,elapsedMs:ms(elapsedMs),stepMs:0,betweenMs:0};
  for(const key of phases)out[key]=0;
  for(const s of steps){
    requireMetric(s&&['slow','local','none'].includes(s.route)&&typeof s.attempted==='boolean');
    if(s.attempted)out.attempted++;
    if(s.status==='selected'){
      requireMetric(s.attempted&&s.route!=='none');
      out.completed++;
      if(s.route==='local')out.localCompleted++;
      else out.slowCompleted++;
    }else if(s.status==='check-selection')out.checkSelections++;
    else{
      requireMetric(s.status==='handoff');
      out.handoffs++;
    }
    for(const key of ['decisions','reviews']){
      const count=s[key];
      requireMetric(Number.isSafeInteger(count)&&count>=0&&Number.isSafeInteger(out[key]+count));
      out[key]+=count;
    }
    out.stepMs=ms(out.stepMs+ms(s.elapsedMs));
    for(const key of phases){
      const duration=Object.hasOwn(s,key)?ms(s[key]):0;
      out[key]=ms(out[key]+duration);
    }
  }
  // Includes initial and trailing waits, polling and controller overhead.
  out.betweenMs=Math.max(0,out.elapsedMs-out.stepMs);
  return out;
}
module.exports={summarizeSteps};
