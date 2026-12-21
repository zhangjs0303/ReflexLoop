'use strict';

// Local, passive observation. A forecast describes a thumbnail ID, never
// authority to act on a screen. The owner supplies both sizes of ONE frame.
function createLiveHistory(){
  const node=typeof module==='object'&&module.exports;
  const sequence=node?require('./screen-sequence.cjs').createScreenSequence:createScreenSequence;
  const branches=node?require('./branch-watch.cjs').createBranchWatch:createBranchWatch;
  const fine=node?require('./detail-watch.cjs').createDetailWatch:createDetailWatch;
  let seq,watch,details,visits,events,alerts,recent,samples,sampleCounts;

  function clear(){
    details?.reset();
    seq=sequence();watch=branches();details=null;
    visits=new Uint16Array(65);events=[];alerts=[];recent=[];
    samples=0;sampleCounts={moving:0,stable:0,uncertain:0};
  }
  clear();
  function gap(){
    seq.gap();recent.length=0;
    // The next event has from=null. The branch watcher treats that as a
    // break, retaining the evidence from completed triples on either side.
  }
  function validate(detail){
    // Reject malformed details before consuming a time or a coarse event.
    if(!(detail instanceof Uint8Array||detail instanceof Uint8ClampedArray)||
       detail.byteLength!==960*540*4||
       (typeof SharedArrayBuffer!=='undefined'&&detail.buffer instanceof SharedArrayBuffer))
      throw Error('invalid-detail-raster');
    for(let i=3;i<detail.byteLength;i+=4)if(detail[i]!==255)throw Error('invalid-detail-raster');
  }
  function observe({atMs,rgba,detail}={}){
    if(samples>=6000)throw Error('live-sample-limit');
    validate(detail);
    const {status,id,next,event}=seq.observe({atMs,rgba});
    samples++;sampleCounts[status]++;
    if(status!=='stable')
      return Object.freeze({status,id,next,event,alert:null,blocked:true,recognitions:0});
    let branch=null;
    if(event){
      if(event.from===null)recent.length=0;
      branch=watch.observe(event);
      visits[id]++;events.push(event);
      recent.push(false);
      if(recent.length>3)recent.shift();
    }

    // Sampling only on transitions would miss a number changing in place.
    details??=fine();
    const delta=details.observe({id,atMs,rgba:detail});
    let alert=null;
    if(delta)alert={kind:'detail',...delta};
    else if(branch)alert={kind:'branch',atMs,id,a:branch.a,b:branch.b,prior:branch.prior};
    else if(event?.verdict==='miss')alert={kind:'miss',atMs,id,expected:event.expected};
    else if(event&&(details.conflict(id)||watch.peek()))alert={kind:'known',atMs,id};
    if(alert){
      alerts.push(Object.freeze(alert));
      recent[recent.length-1]=true;
    }
    return Object.freeze({status,id,next,event,alert,blocked:recent.includes(true),
      recognitions:visits[id]-1});
  }
  function report(){
    // Copy only the numeric event/alert records, never frames, crops, DOM
    // objects, source names, app identifiers or arbitrary input fields.
    return Object.freeze({sampleCount:samples,events:Object.freeze(events.slice()),
      alerts:Object.freeze(alerts.slice()),totals:seq.totals(),
      sampleCounts:Object.freeze({...sampleCounts})});
  }
  return Object.freeze({observe,gap,report,clear});
}
if(typeof module==='object'&&module.exports)module.exports={createLiveHistory};
