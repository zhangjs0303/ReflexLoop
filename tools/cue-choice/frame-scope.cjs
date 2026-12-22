'use strict';
// A host frame is decoded once per request. Only a freshly encoded PNG
// created here can be a key. No caller can register pixels for arbitrary
// bytes. OCR and host input always receive separate buffers.
const {rgbPlane,encodePlane}=require('./sdk.cjs');
const {snapshot}=require('./switch-map.cjs');
const pinned=new WeakMap();
const need=ok=>{if(!ok)throw Object.assign(Error('invalid-switch-capture'),{code:'invalid-switch-capture'});};
function frameScope(){
  const items=[];
  let closed=false,reused=0;
  function clean(raw){
    need(!closed&&items.length<2);
    const image=rgbPlane(raw);
    need(image.width*image.height<=4194304);
    const key=encodePlane(image).png;
    need(key.length<=8388608);
    pinned.set(key,{image,bytes:Buffer.from(key),hit:()=>reused++});
    items.push(key);
    return {clean:key,width:image.width,height:image.height};
  }
  function close(){
    const counts=Object.freeze({pinned:items.length,reused});
    closed=true;
    for(const key of items){
      const entry=pinned.get(key);
      entry.image.pixels.fill(0);entry.bytes.fill(0);pinned.delete(key);
    }
    items.length=0;
    return counts;
  }
  return {clean,close};
}
function readRaster(png){
  const record=pinned.get(png);
  if(!record)return snapshot(png);
  need(record.bytes.equals(png));
  record.hit();
  const {width,height,pixels}=record.image;
  return {width,height,pixels:Buffer.from(pixels)};
}
module.exports={frameScope,readRaster};
