'use strict';
// Optional source of visible text for Chromium. The scoped CDP reader
// returns label rectangles only. It cannot authorize input, supply switch
// locations, identify the active screen or tell the pilot the selected state.
const {createWebTargets,rgbPlane}=require('./sdk.cjs');
const readers=new WeakSet();
const need=ok=>{if(!ok)throw Object.assign(Error('web-mark-frame'),{code:'web-mark-frame'});};
function createWebMarkLabels({page,selector}={}){
  const labels=createWebTargets({page,selector});
  async function recognize(png,{signal}={}){
    signal?.throwIfAborted();
    const shot=await page.screenshot({type:'png',scale:'css',fullPage:false,caret:'initial'});
    signal?.throwIfAborted();
    const a=rgbPlane(png),b=rgbPlane(shot);
    need(a.width===b.width&&a.height===b.height&&a.pixels.equals(b.pixels));
    const {width,height}=a;
    const rows=await labels({png:shot,width,height,version:0},{signal});
    need(rows.length>=2&&rows.length<=16);
    return {width,height,lines:rows.map(({text,x,y,width,height})=>
      ({text,x,y,width,height,confidence:1}))};
  }
  readers.add(recognize);
  return Object.freeze(recognize);
}
const isWebMarkLabels=fn=>readers.has(fn);
module.exports={createWebMarkLabels,isWebMarkLabels};
