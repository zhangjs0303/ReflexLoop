'use strict';

// Cache local transcriptions, not proposed choices, positions or grants.
// Only for disjoint controls whose full captions live inside their boxes.
const {createHash}=require('node:crypto');
const {isDeepStrictEqual}=require('node:util');
const {isPromise,isProxy}=require('node:util/types');
const {performance}=require('node:perf_hooks');
const {createOCRTargets,encodePlane,rgbPlane}=require('./sdk.cjs');
const {createMacOCRWorker}=require('./macos/ocr-worker.cjs');
const MiB=1024*1024;
const hash=buf=>createHash('sha256').update(buf).digest('hex');
const coords=['x','y','width','height'];
const check=ok=>{if(!ok)throw Error('region-unavailable');};
const int=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
function record(o,allowed,optional=false){
  check(o&&typeof o==='object'&&!isProxy(o)&&Object.getPrototypeOf(o)===Object.prototype);
  const d=Object.getOwnPropertyDescriptors(o),names=Reflect.ownKeys(d);
  check(optional||names.length===allowed.length);
  const result=Object.create(null);
  for(const k of names){
    check(allowed.includes(k)&&d[k].enumerable&&Object.hasOwn(d[k],'value'));
    result[k]=d[k].value;
  }
  return {...result};
}
function entries(raw,min,max,fields){
  check(!isProxy(raw)&&Array.isArray(raw)&&Object.getPrototypeOf(raw)===Array.prototype&&
    int(raw.length,min,max)&&Reflect.ownKeys(raw).length===raw.length+1);
  const out=[];
  for(let i=0;i<raw.length;i++){
    const d=Object.getOwnPropertyDescriptor(raw,i);
    check(d?.enumerable&&Object.hasOwn(d,'value'));
    out.push(record(d.value,fields));
  }
  return out;
}
function crop(plane,box){
  const {width:w,height:h,x,y}=box;
  const pixels=Buffer.alloc(w*h*3);
  for(let row=0;row<h;row++){
    const start=3*((row+y)*plane.width+x);
    plane.pixels.copy(pixels,row*w*3,start,start+w*3);
  }
  return pixels;
}
function oneLine(raw,box){
  const {width,height,lines}=record(raw,['width','height','lines']);
  check(width===box.width&&height===box.height);
  const [line]=entries(lines,1,1,[...coords,'text','confidence']);
  // A caption touching the extraction boundary could be a cropped word.
  check(int(line.x,2,width-3)&&int(line.y,2,height-3)&&
    int(line.width,1,width-line.x-2)&&int(line.height,1,height-line.y-2));
  return line;
}
function createRegionTargets(config){
  return makeReader(record(config,['regions','recognize','minConfidence','ttlMs','maxBytes'],true));
}
function createMacRegionTargets(config){
  const {timeoutMs,...opts}=record(config,['regions','minConfidence','timeoutMs','ttlMs','maxBytes'],true);
  const worker=createMacOCRWorker({timeoutMs});
  return makeReader({...opts,recognize:worker},worker.close);
}
function makeReader({regions,recognize,minConfidence=.9,ttlMs=15000,maxBytes=16*MiB},shutdown){
  check([regions,recognize].every(f=>typeof f==='function'&&!isProxy(f))&&
    Number.isFinite(minConfidence)&&minConfidence>=0&&minConfidence<=1&&
    int(ttlMs,1,60000)&&int(maxBytes,1,64*MiB));
  const cache=new Map();
  const counts={scans:0,reused:0,rechecks:0,accepted:0,rejected:0,evicted:0};
  let bytes=0,floor=0,receipt,expiry,job,closed=false,outstanding=0;
  function remove(key){
    const entry=cache.get(key);
    bytes-=entry.pixels.length;entry.pixels.fill(0);
    cache.delete(key);
  }
  function purge(){
    const now=performance.now();
    if(receipt&&receipt.until<=now)receipt=undefined;
    for(const [key,v] of cache)if(v.until<=now)remove(key);
  }
  function alarm(){
    clearTimeout(expiry);
    let until=receipt?.until??Infinity;
    for(const item of cache.values())until=Math.min(until,item.until);
    if(Number.isFinite(until)){
      expiry=setTimeout(()=>{purge();alarm();},Math.max(1,Math.ceil(until-performance.now())));
      expiry.unref();
    }
  }
  function clear(){
    clearTimeout(expiry);receipt=undefined;
    for(const key of cache.keys())remove(key);
    job?.abort();
  }
  async function close(){
    closed=true;clear();
    if(shutdown)await shutdown();
  }
  function store(entry){
    const {pixels,key}=entry;
    if(entry.until<=performance.now()||pixels.length>maxBytes)return;
    if(cache.has(key))remove(key);
    while(cache.size>=128||bytes+pixels.length>maxBytes){
      remove(cache.keys().next().value);counts.evicted++;
    }
    cache.set(key,entry);
    bytes+=pixels.length;
  }
  // Reject promptly on cancellation. Keep the reader occupied until even a
  // non-cooperative pending callback settles, to prevent a queue of work.
  async function invoke(fn,arg,signal,copy){
    signal.throwIfAborted();
    const value=fn(arg,{signal});
    check(!isProxy(value));
    if(!isPromise(value)){signal.throwIfAborted();return copy(value);}
    check(Object.getPrototypeOf(value)===Promise.prototype&&!Object.hasOwn(value,'then')&&
      !Object.hasOwn(value,'constructor'));
    let cancel;
    const abort=new Promise((_,reject)=>{
      cancel=()=>reject(Error('cancelled'));
      if(signal.aborted)cancel();else signal.addEventListener('abort',cancel,{once:true});
    });
    outstanding++;
    try{
      const settled=value.finally(()=>{outstanding--;});
      const raw=await Promise.race([settled,abort]);
      signal.throwIfAborted();
      return copy(raw);
    }finally{signal.removeEventListener('abort',cancel);}
  }
  async function readTargets(raw,options={}){
    check(!closed&&!job&&!outstanding);
    job=new AbortController();
    const controller=job,signal=controller.signal,abort=()=>controller.abort();
    const staged=[];
    let parent;
    try{
      purge();
      const previous=receipt;receipt=undefined;
      const {png,width,height,version}=record(raw,['png','width','height','version']);
      check(Number.isSafeInteger(version)&&version>0&&version>=floor);
      const again=version===floor;
      floor=version;
      const opts=record(options,['signal'],true);
      check(opts.signal===undefined||!isProxy(opts.signal)&&opts.signal instanceof AbortSignal);
      parent=opts.signal;
      parent?.throwIfAborted();parent?.addEventListener('abort',abort,{once:true});
      check(!isProxy(png)&&Buffer.isBuffer(png)&&png.length<=8*MiB&&!(png.buffer instanceof SharedArrayBuffer));
      const stamp=hash(png);
      check(!again||previous&&previous.stamp===stamp&&previous.until>performance.now());
      let boxes,scan,reused=0,deadline=Infinity;
      // The existing reader validates the full PNG and disjoint grant
      // BEFORE any crop is made, then checks the complete list as a unit.
      const read=createOCRTargets({minConfidence,
        async regions(frame){
          boxes=await invoke(regions,frame,signal,r=>entries(r,2,128,coords));
          check(!again||isDeepStrictEqual(previous.boxes,boxes));
          return boxes;
        },
        async recognize(full){
          check(hash(full)===stamp);
          if(again){
            deadline=previous.until;
            return previous.scan;
          }
          const plane=rgbPlane(full),lines=[];
          const seen=new Set();
          for(const box of boxes){
            signal.throwIfAborted();
            const {x,y,width:w,height:h}=box;
            check(w>=5&&h>=5);
            const pixels=crop(plane,box),key=w+'x'+h+'-'+hash(pixels);
            check(!seen.has(key));seen.add(key);
            const item=cache.get(key);
            let line;
            if(item&&item.until>performance.now()&&item.pixels.equals(pixels)){
              reused++;line=item.line;
              deadline=Math.min(deadline,item.until);
              pixels.fill(0);
            }else{
              const input=encodePlane({width:w,height:h,pixels}).png;
              check(input.length<=8*MiB);
              const before=hash(input);
              counts.scans++;
              line=await invoke(recognize,input,signal,r=>oneLine(r,box));
              check(hash(input)===before);
              const until=performance.now()+ttlMs;
              staged.push({key,pixels,line,until});
              deadline=Math.min(deadline,until);
            }
            lines.push({...line,x:x+line.x,y:y+line.y});
          }
          scan={width,height,lines};
          return scan;
        }
      });
      const rows=await read({png,width,height,version},{signal});
      signal.throwIfAborted();
      check(!closed&&hash(png)===stamp&&performance.now()<deadline&&rows.length===boxes.length);
      if(again)counts.rechecks++;
      else{
        for(const item of staged)store(item);
        counts.reused+=reused;
        receipt={stamp,boxes,scan,until:deadline};
      }
      counts.accepted++;
      return rows;
    }catch{
      controller.abort();
      counts.rejected++;
      throw Error('region-unavailable');
    }finally{
      for(const entry of staged)if(cache.get(entry.key)!==entry)entry.pixels.fill(0);
      parent?.removeEventListener('abort',abort);
      job=undefined;alarm();
    }
  }
  const stats=()=>{purge();return Object.freeze({...counts,bytes,entries:cache.size,
    busy:!!job||outstanding>0,closed});};
  Object.defineProperties(readTargets,{clear:{value:clear},close:{value:close},stats:{value:stats}});
  return Object.freeze(readTargets);
}
module.exports={createRegionTargets,createMacRegionTargets};
