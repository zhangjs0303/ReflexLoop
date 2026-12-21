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
module.exports={createMacTargets};
