'use strict';

// Score the forecasts available on leaving a stable view, not every raw
// thumbnail prediction in totals. This only describes observed transitions.
function reviewObservation(report){
  const {events,alerts}=report||{};
  const invalid=()=>{throw Error('invalid-observation-report');};
  if(!Array.isArray(events)||!Array.isArray(alerts))invalid();
  const validId=n=>Number.isInteger(n)&&n>=1&&n<=64;
  const kinds=['detail','known','branch','miss'];
  let matched=0,changed=0,unjudged=0,example=null;
  let cursor=0,lastAlert=-1,blockedThrough=-1;
  for(let i=0;i<events.length;i++){
    const event=events[i],previous=events[i-1];
    if(!event||!validId(event.id)||!Number.isSafeInteger(event.atMs)||
        event.atMs<0||i&&event.atMs<=previous.atMs||
        event.next!==null&&!validId(event.next))invalid();
    const {from,id,atMs,expected}=event;
    if(from===null){
      if(expected!==null)invalid();
      blockedThrough=-1;
    }else if(!previous||previous.id!==from||previous.next!==expected)invalid();

    // A detail alert can arrive at any time during this visit. Assign it
    // to the current arrival, never to the next occurrence of the same ID.
    const until=events[i+1]?.atMs??Infinity;
    let first=null;
    while(cursor<alerts.length){
      const alert=alerts[cursor];
      if(!alert||!Number.isSafeInteger(alert.atMs)||alert.atMs<atMs||alert.atMs<lastAlert)invalid();
      if(alert.atMs>=until)break;
      if(alert.id!==id||!kinds.includes(alert.kind))invalid();
      first??=alert;
      lastAlert=alert.atMs;cursor++;
    }
    const miss=expected!==null&&expected!==id;
    if(from!==null){
      // Check the previous view's eligibility BEFORE updating the block.
      // A contradiction at the destination must count against the forecast.
      if(expected===null||i-1<=blockedThrough)unjudged++;
      else if(first||miss){
        changed++;
        const issue=miss&&first?.atMs!==atMs?null:first;
        example??=Object.freeze({atMs:issue?.atMs??atMs,from,expected,id,kind:issue?.kind??'miss'});
      }else matched++;
    }
    // Mirror createLiveHistory: an alert suppresses outgoing forecasts
    // from this visit and the next two, unless the observation breaks.
    if(first||miss)blockedThrough=i+2;
  }
  if(cursor!==alerts.length)invalid();
  return Object.freeze({forecasts:matched+changed,matched,changed,unjudged,example});
}
if(typeof module==='object'&&module.exports)module.exports={reviewObservation};
