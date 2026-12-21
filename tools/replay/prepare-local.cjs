'use strict';

// Node only. One trusted, read-only preprocessor and one stream per instance.
// Offload CPU work in prepare; setImmediate alone does not create a thread.
// The host supplies a thumbnail and the full PNG from the SAME capture.
// Only PNGs attached to new stable events are decoded, stored or processed.
// A prediction can start local work. It can never authorize an action.
const {performance}=require('node:perf_hooks');
const {isDeepStrictEqual}=require('node:util');
const {createScreenSequence}=require('./screen-sequence.cjs');
const {rgbPlane}=require('../cue-choice/sdk.cjs');
const MiB=1024*1024,historyMs=30000;
function owned(bytes){
  const copy=Buffer.alloc(bytes.length);
  copy.set(bytes);
  return copy;
}

function createLocalPreparation({prepare,ttlMs=5000,maxBytes=16*MiB}={}){
  if(typeof prepare!=='function'||!Number.isSafeInteger(ttlMs)||ttlMs<1||ttlMs>historyMs||
    !Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>64*MiB)throw Error('invalid-preparation-options');
  let sequence=createScreenSequence(),pending=null,busy=false,bytes=0,at=-1,epoch=0;
  // Count resident encoded PNG and JSON bytes. Scratch buffers, the bounded
  // thumbnail sequence and the callback's working memory are separate.
  const views=new Map();
  const counts={started:0,ready:0,used:0,skippedBusy:0,discarded:0,errors:0};
  const expired=slot=>at-slot.at>=slot.age||performance.now()>=slot.until;
  function finish(used=false){
    const job=pending;
    if(!job)return;
    pending=null;
    clearTimeout(job.timer);
    bytes-=job.answer?.length??0;
    job.answer?.fill(0);
    job.answer=null;
    if(used)counts.used++;
    else counts.discarded++;
    if(job.dispatch){
      clearImmediate(job.dispatch);
      job.dispatch=null;
      busy=false;
    }else if(busy){
      // Abort can synchronously notify the host, including gap() or close().
      if(job.input?.length)job.input.fill(0);
      job.input=null;
      job.controller.abort();
    }
  }
  function remove(id,retain){
    const slot=views.get(id);
    if(!slot)return;
    clearTimeout(slot.timer);
    views.delete(id);
    bytes-=slot.png.length;
    if(slot.png!==retain)slot.png.fill(0);
    if(pending?.id===id)finish();
  }
  function purge(){
    if(pending&&expired(pending))finish();
    for(const [id,slot] of views)if(expired(slot))remove(id);
  }
  function clear(){
    finish();
    for(const id of views.keys())remove(id);
  }
  function room(size,keep=null){
    for(const id of views.keys()){
      if(bytes+size<=maxBytes)break;
      if(id!==keep)remove(id);
    }
    return bytes+size<=maxBytes;
  }
  function remember(id,png){
    remove(id,png);
    if(png.length>maxBytes)return;
    room(png.length);
    const timer=setTimeout(()=>remove(id),historyMs);
    timer.unref();
    views.set(id,{png,at,age:historyMs,until:performance.now()+historyMs,timer});
    bytes+=png.length;
  }
  async function work(job){
    job.dispatch=null;
    try{
      purge();
      if(pending!==job)return;
      job.input=owned(views.get(job.id).png);
      const value=await prepare(job.input,{signal:job.controller.signal});
      purge();
      if(pending!==job)return;
      const text=JSON.stringify(value);
      if(!job.input.equals(views.get(job.id).png)||!text||text==='null'||Buffer.byteLength(text)>MiB||
        !isDeepStrictEqual(value,JSON.parse(text)))throw Error('invalid-preparation');
      const answer=Buffer.alloc(Buffer.byteLength(text));
      answer.write(text);
      purge();
      if(pending!==job)return;
      if(!room(answer.length,job.id))return finish();
      job.answer=answer;
      bytes+=answer.length;
      counts.ready++;
    }catch{
      if(pending===job){counts.errors++;finish();}
    }finally{
      // Cancellation is advisory. Even an uncooperative callback must settle
      // before a new one may start. No backlog and no overlapping workers.
      if(job.input?.length)job.input.fill(0);
      job.input=null;
      busy=false;
    }
  }
  function schedule(event){
    if(!views.has(event.next))return false;
    if(busy){counts.skippedBusy++;return false;}
    const job={id:event.next,index:event.index+1,at,age:ttlMs,until:performance.now()+ttlMs,
      controller:new AbortController(),answer:null};
    job.timer=setTimeout(()=>{if(pending===job)finish();},ttlMs);
    job.timer.unref();
    pending=job;busy=true;counts.started++;
    job.dispatch=setImmediate(work,job);
    return true;
  }
  function observe(input){
    if(!sequence)throw Error('preparation-closed');
    const current=epoch;
    try{
      const {atMs,rgba,png}=input;
      if(!Buffer.isBuffer(png)||png.length<45||png.length>8*MiB||
        png.buffer instanceof SharedArrayBuffer)throw Error('invalid-frame-png');
      const breaks=sequence.totals().breaks;
      const row=sequence.observe({atMs,rgba}),e=row.event;
      if(sequence.totals().breaks!==breaks||row.status==='uncertain')clear();
      at=atMs;
      purge();
      let prepared=null,scheduled=false;
      if(e){
        let snapshot=views.get(e.id)?.png;
        const exact=snapshot&&snapshot.equals(png);
        if(!exact){
          snapshot=owned(png);
          rgbPlane(snapshot); // Validate once, on first sight or changed bytes.
        }
        purge();
        if(pending?.answer&&pending.id===e.id&&pending.index===e.index&&
          e.verdict==='hit'&&e.expected===e.id&&views.get(e.id)?.png===snapshot){
          const value=JSON.parse(pending.answer);
          purge();
          if(pending)prepared=value;
        }
        finish(prepared!==null);
        // An abort listener can invalidate this observation synchronously.
        // Never restore a retired stream or a template purged during decode.
        if(current!==epoch)throw Error('preparation-interrupted');
        if(!exact||views.get(e.id)?.png===snapshot)remember(e.id,snapshot);
        scheduled=schedule(e);
      }
      if(current!==epoch)throw Error('preparation-interrupted');
      return Object.freeze({...row,prepared,scheduled});
    }catch(err){
      // Invalid full images can be detected only after the thumbnail visit.
      // Discard that stream's history rather than training on a bad capture.
      if(current===epoch){epoch++;sequence=createScreenSequence();clear();}
      throw err;
    }
  }
  // Withdraw speculative work without losing the stream or inventing a gap.
  // In the same turn as observe(), this runs before setImmediate starts OCR.
  function cancelPreparation(){
    if(!pending)return false;
    finish();
    return true;
  }
  function gap(){epoch++;sequence?.gap();clear();}
  function close(){epoch++;sequence=null;prepare=null;clear();}
  function stats(){
    purge();
    return Object.freeze({...counts,busy,bytes,templates:views.size,closed:!sequence});
  }
  return Object.freeze({observe,gap,close,stats,cancelPreparation});
}
module.exports={createLocalPreparation};
