'use strict';
// macOS only at construction. One observer per exclusive host session.
// A repeated reading may reuse OCR, never region authorization. No input.
const {createHash}=require('node:crypto');
const {isProxy}=require('node:util/types');
const {performance}=require('node:perf_hooks');
const {createOCRTargets,rgbPlane,encodePlane}=require('./sdk.cjs');
const {createMacOCRWorker}=require('./macos/ocr-worker.cjs');
const ttl=15000;
const digest=b=>createHash('sha256').update(b).digest('hex');
function check(ok){
  if(!ok)throw Object.assign(Error('mac-targets-unavailable'),{code:'mac-targets-unavailable'});
}
function fields(o,names){
  check(o&&typeof o==='object'&&!isProxy(o)&&Object.getPrototypeOf(o)===Object.prototype);
  const out=Object.create(null),props=Object.getOwnPropertyDescriptors(o);
  for(const name of Reflect.ownKeys(props)){
    check(names.includes(name)&&props[name].enumerable&&Object.hasOwn(props[name],'value'));
    out[name]=props[name].value;
  }
  return out;
}
function createMacTargets(config){
  return makeReader(config);
}
function makeReader(config,consume){
  const {regions,minConfidence=.9,timeoutMs}=fields(config,['regions','minConfidence','timeoutMs']);
  check(typeof regions==='function'&&!isProxy(regions)&&Number.isFinite(minConfidence)&&
    minConfidence>=0&&minConfidence<=1);
  const worker=createMacOCRWorker({timeoutMs});
  let floor=0,cached,timer,busy=false,closed=false,hits=0;
  function clear(){
    clearTimeout(timer);cached=undefined;
  }
  async function readTargets(raw,options={}){
    check(!closed&&!busy);
    busy=true;
    const previous=cached;
    clear();
    try{
      const frame=fields(raw,['png','width','height','version']);
      const {signal}=fields(options,['signal']);
      const {png,version,width,height}=frame;
      check(Number.isSafeInteger(version)&&version>0&&version>=floor);
      const second=version===floor;
      floor=version;
      check(!isProxy(png)&&Buffer.isBuffer(png)&&png.length<=8388608&&png.length>=45);
      const stamp=digest(png);
      check(!second||previous&&previous.stamp===stamp&&performance.now()<previous.until);
      let scan;
      // The base reader validates the current PNG and validates a new region
      // grant BEFORE calling recognize on both reads. It also recalculates
      // containment, contrast, confidence and uniqueness from scratch.
      const read=createOCRTargets({regions,minConfidence,recognize:async(bytes,{signal})=>{
        check(!closed&&digest(bytes)===stamp);
        if(second){
          check(performance.now()<previous.until);
          return previous.scan;
        }
        if(consume){
          scan=consume(version,bytes);
          if(scan)return scan;
        }
        // Drop metadata and orientation, paths and other ancillary PNG chunks.
        const clean=encodePlane(rgbPlane(bytes)).png;
        scan=await worker(clean,{signal});
        return scan;
      }});
      const rows=await read({png,width,height,version},{signal});
      check(!closed&&digest(png)===stamp&&rows.length>=2);
      if(second){
        check(performance.now()<previous.until);
        hits++;
      }else{
        cached={stamp,scan,until:performance.now()+ttl};
        timer=setTimeout(clear,ttl);
        timer.unref();
      }
      return rows;
    }finally{busy=false;}
  }
  Object.defineProperties(readTargets,{
    close:{value:async()=>{closed=true;clear();await worker.close();}},
    stats:{value:()=>Object.freeze({...worker.stats(),busy,closed,cacheHits:hits})}
  });
  return Object.freeze(readTargets);
}
// Optional, one stream per exclusive session. The background worker only
// sees previously observed images. Waiting for it is never on the read path.
function thumbnail(png){
  // Nearest cell centres for hosts with no native thumbnail stream.
  // This is only a sequence cue. Never use it for the final identity check.
  const {pixels,width,height}=rgbPlane(png);
  const out=new Uint8Array(128*72*4);
  for(let y=0;y<72;y++)for(let x=0;x<128;x++){
    const i=4*(y*128+x),j=3*(Math.floor((y+.5)*height/72)*width+Math.floor((x+.5)*width/128));
    out[i]=pixels[j];out[i+1]=pixels[j+1];out[i+2]=pixels[j+2];out[i+3]=255;
  }
  return out;
}
function createAnticipatingMacTargets(config){
  const {createLocalPreparation}=require('../replay/prepare-local.cjs');
  const {createBranchWatch}=require('../replay/branch-watch.cjs');
  const {regions,minConfidence,timeoutMs,ttlMs,maxBytes}=fields(config,
    ['regions','minConfidence','timeoutMs','ttlMs','maxBytes']);
  const background=createMacOCRWorker({timeoutMs});
  const branch=createBranchWatch();
  const prep=createLocalPreparation({ttlMs,maxBytes,prepare:async(bytes,{signal})=>{
    signal.throwIfAborted();
    return background(encodePlane(rgbPlane(bytes)).png,{signal});
  }});
  // One digest per coarse identity, never a copy of the original image.
  // A collision during a held view may arrive without another event. Once
  // observed it disqualifies that ID for the entire session, even after gap().
  const firstStamps=new Map(),conflicted=new Set(),recent=[];
  let ticket,timer,stamp,lastBytes,latest=0,epoch=0,consumed=0,closed=false,paused=true,withdrawn=0;
  function discard(){
    clearTimeout(timer);
    ticket?.png.fill(0);
    ticket=undefined;
  }
  const read=makeReader({regions,minConfidence,timeoutMs},(version,png)=>{
    const item=ticket;
    const valid=item&&item.version===version&&performance.now()<item.until&&item.png.equals(png);
    discard();
    if(!valid)return null;
    consumed++;
    return item.scan;
  });
  function observe(raw){
    check(!closed);
    try{
      const {version,atMs,rgba,png}=fields(raw,['version','atMs','rgba','png']);
      check(Number.isSafeInteger(version)&&version>0&&version>=latest&&!isProxy(png)&&
        Buffer.isBuffer(png)&&png.length<=8388608&&!(png.buffer instanceof SharedArrayBuffer));
      const current=digest(png);
      // Multiple samples of one render epoch are legitimate. A different
      // image, or returning after a gap, always requires a newer epoch.
      check(version!==latest||lastBytes===current);
      lastBytes=current;
      if(version!==latest){discard();epoch++;}
      latest=version;
      const {prepared,...row}=prep.observe({atMs,rgba:rgba===undefined?thumbnail(png):rgba,png});
      stamp=row.status==='stable'?current:null;
      if(!stamp||ticket&&performance.now()>=ticket.until){discard();epoch++;}
      const conflict=row.event?branch.observe(row.event):null;
      if(row.event){
        if(row.event.from===null)recent.length=0;
        recent.push(row.id);
        if(recent.length>3)recent.shift();
        paused=!!(conflict||branch.peek()||row.event.verdict==='miss'||row.event.from===null);
      }
      if(stamp){
        if(!firstStamps.has(row.id))firstStamps.set(row.id,current);
        else if(firstStamps.get(row.id)!==current)conflicted.add(row.id);
      }
      // The current action can depend on a prediction made from two older
      // views. A clean target alone cannot clear a conflict in that context.
      const detailConflict=conflicted.has(row.id);
      const detailPaused=!!stamp&&recent.some(id=>conflicted.has(id));
      if(detailPaused){paused=true;discard();}
      // A forecast for the next screen depends on only the last two IDs.
      // Withdraw before the worker starts, or cancel the preparation if
      // a held screen silently diverges after the job started.
      const invalidForecast=!!stamp&&row.next!==null&&
        (conflicted.has(row.next)||recent.slice(-2).some(id=>conflicted.has(id)));
      if(invalidForecast&&prep.cancelPreparation())withdrawn++;
      if(prepared&&!detailPaused){
        discard();
        // Extra copy belongs to one confirmed frame, not the template store.
        // Do not give text to the agent before the current grant is checked.
        const life=Math.min(1000,ttlMs??5000);
        ticket={version,png:Buffer.from(png),scan:prepared,until:performance.now()+life};
        timer=setTimeout(discard,life);
        timer.unref();
      }
      return Object.freeze({...row,scheduled:row.scheduled&&!invalidForecast,conflict,knownBranch:row.id?branch.peek():null,available:!!ticket,
        detailConflict,detailPaused,pausedLocal:!stamp||paused});
    }catch(err){
      // A rejected sample can reset the inner sequence's identity namespace.
      // Do not correlate new IDs with old evidence. Retire this stream.
      void close();
      throw err;
    }
  }
  function verify({png,version}){
    check(!closed&&stamp&&version===latest);
    if(isProxy(png)||!Buffer.isBuffer(png)||png.length>8388608||
      png.buffer instanceof SharedArrayBuffer||digest(png)!==stamp){
      gap();
      check(false);
    }
  }
  function pauseLocal(raw){
    verify(fields(raw,['png','version']));
    return paused;
  }
  async function readTargets(raw,options){
    verify(fields(raw,['png','width','height','version']));
    const start=epoch;
    const rows=await read(raw,options);
    check(!closed&&start===epoch);
    return rows;
  }
  function gap(){
    check(!closed);
    epoch++;
    discard();prep.gap();
    // The event after a gap will have from=null. Block reads in between.
    stamp=lastBytes=null;paused=true;recent.length=0;
  }
  async function close(){
    closed=true;discard();prep.close();branch.reset();
    firstStamps.clear();recent.length=0;stamp=lastBytes=null;
    await Promise.all([read.close(),background.close()]);
  }
  const stats=()=>Object.freeze({consumed,closed,detailConflicts:conflicted.size,withdrawn,foreground:read.stats(),
    background:background.stats(),preparation:prep.stats()});
  return Object.freeze({observe,readTargets,pauseLocal,stats,gap,close});
}
module.exports={createMacTargets,createAnticipatingMacTargets};
