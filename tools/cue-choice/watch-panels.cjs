'use strict';
// Watch chooses a *candidate* namespace. Authority, background integrity
// and the exact effect of a click are established separately by the pilot.
const {createHash}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const {setTimeout:pause}=require('node:timers/promises');
const {createLiveHistory}=require('../replay/live-history.cjs');
const {createDetailWatch}=require('../replay/detail-watch.cjs');
const {readRaster}=require('./frame-scope.cjs');
const need=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
const stamp=png=>createHash('sha256').update(png).digest('hex');
function scale({width,height,pixels},w,h){
  const out=new Uint8Array(w*h*4);
  for(let y=0,j=0;y<h;y++){
    const row=Math.floor((y+.5)*height/h)*width;
    for(let x=0;x<w;x++){
      const k=3*(row+Math.floor((x+.5)*width/w));
      out[j++]=pixels[k];out[j++]=pixels[k+1];out[j++]=pixels[k+2];out[j++]=255;
    }
  }
  return out;
}
function raster(png){
  const a=readRaster(png);
  return {rgba:scale(a,128,72),detail:scale(a,960,540)};
}
// If a small popup creates a new thumbnail ID, don't silently declare a
// brand-new panel. This is an extra veto, never positive authorization.
function near(a,b){
  let large=0;
  for(let i=0;i<a.length;i+=4){
    if(Math.max(Math.abs(a[i]-b[i]),Math.abs(a[i+1]-b[i+1]),Math.abs(a[i+2]-b[i+2]))>48)large++;
  }
  return large*50<=a.length/4;
}
function createPanelWatch(){
  const history=createLiveHistory(),references=new Map(),approved=new Map(),departures=new Map();
  let last=null;
  // A near copy can never become a fresh panel. Suppress speculative OCR
  // only. The normal history, detail and exact-frame checks still run.
  function canAdd(view){
    return references.size<4&&![...references.values()].some(other=>near(other.rgba,view.rgba));
  }
  function mayPreview(png){
    return !approved.has(stamp(png))&&canAdd(raster(png));
  }
  function clear(){
    for(const {rgba,detail} of references.values()){rgba.fill(0);detail.fill(0);}
    last?.view.detail.fill(0);last?.view.rgba.fill(0);
    references.clear();approved.clear();departures.clear();last=null;history.clear();
  }
  // Ordinary operation keeps the same visit. Only explicit, trusted
  // navigation can propose another page, and it never supplies the page ID.
  async function route({before,acquired,visit,locked,read,guard,signal,diagnose,resume,waited,onNovel,lead}){
    guard();
    need(Number.isSafeInteger(visit)&&visit>=0&&(!last||visit>=last.visit),'watch-invalid-visit');
    const key=stamp(before.clean),known=approved.get(key);
    if(resume){
      need(last&&visit===last.visit&&key===last.key&&known===last.id&&
        before.version!==last.version&&before.version!==resume.version,'watch-restore-mismatch');
    }
    if(last?.visit===visit&&key!==last.key){
      // An unannounced change within a visit cannot become a new page,
      // even when the image happens to resemble a different approved page.
      // Compare against the last ACTUAL postcondition. Keep this alert out
      // of the navigation history, which holds only settled panel visits.
      const current=raster(before.clean),id=last.id;
      const fine=createDetailWatch();
      let box;
      try{
        fine.observe({id,atMs:last.atMs,rgba:last.view.detail});
        const diff=fine.observe({id,atMs:Math.max(last.atMs+1,Math.floor(performance.now())),rgba:current.detail});
        if(diff){
          const {x,y,width,height,changed}=diff;
          box=Object.freeze({x,y,width,height,changed});
        }
      }finally{fine.reset();}
      diagnose({id,mode:'conflict',samples:1,...(box?{alert:'detail',box}:{})});
      need(near(last.view.rgba,current.rgba),'watch-unexpected-panel');
      need(false,box?'watch-detail-change':'watch-unverified-frame');
    }
    if(!resume&&last?.visit===visit&&key===last.key&&before.version===last.version){
      diagnose({id:last.id,mode:'receipt',samples:1});
      return {id:last.id,visit,key};
    }
    // A host-held freeze is stronger than a timer on a busy surface.
    // Only the latest confirmed postcondition of a different panel can
    // qualify. Never promote a thumbnail, old state or training example.
    if(locked&&known&&last&&visit>last.visit&&known!==last.id&&!resume&&!lead){
      const saved=departures.get(known);
      need(saved&&saved.key===key&&saved.raw===stamp(before.raw),'watch-return-drift');
      need(references.has(known),'watch-stale-reference');
      guard();await read();guard();
      const spanMs=Math.floor(performance.now())-Math.floor(acquired);
      need(spanMs<=250,'watch-return-gap');
      history.gap();
      diagnose({id:known,mode:'locked-return',samples:2,spanMs});
      return {id:known,visit,key};
    }
    const view=known?references.get(known):raster(before.clean);
    need(view,'watch-stale-reference');
    // Only exact frames acquired by this pilot can supply earlier
    // timestamps. Never manufacture elapsed time or infer across a gap.
    history.gap();
    const now=Math.floor(acquired);
    const prior=lead?.times??[];
    const use=prior.length&&now>prior.at(-1)&&now-prior.at(-1)<=250;
    const credited=use?prior.length:0;
    if(use)for(const atMs of prior){
      // A stable earlier sample may itself trip the independent history
      // veto. Never hide it behind a subsequent observation.
      const past=history.observe({atMs,...view});
      need(past.status!=='uncertain','watch-unstable');
      if(past.status==='stable')need(!past.blocked&&!past.alert,'watch-detail-change');
    }
    let result,samples=0,first=use?prior[0]:now,previous=now,held=credited;
    while(samples<8){
      if(samples){
        const at=performance.now();
        // Anchor the poll to the capture, not to the end of decoding.
        // On the last interval aim for the remaining span, avoiding a
        // fifth 90 ms sleep on fast hosts. Only actual reads earn time.
        const remaining=first+301-at; // Allow for integer clock rounding.
        const delay=held>=3?remaining:Math.min(90-(at-previous),remaining/(4-held));
        await pause(Math.max(1,Math.ceil(delay)),undefined,{signal});
        waited?.(performance.now()-at);
        guard();await read();guard();
      }
      const atMs=samples?Math.floor(performance.now()):now;
      if(atMs-previous>250){first=atMs;held=0;}
      previous=atMs;held++;samples++;
      result=history.observe({atMs,...view});
      if(samples===1&&!known&&!resume&&last&&visit>last.visit&&result.status==='moving'&&onNovel&&canAdd(view))onNovel(use);
      if(result.status==='stable'||result.status==='uncertain')break;
    }
    const {id,alert}=result;
    diagnose({id,mode:resume?'restored':known?'revisit':'observe',samples:held,spanMs:previous-first,
      ...(lead?{earlierSamples:Math.max(0,held-samples),liveSamples:samples,
        observedSamples:lead.samples,observationMs:lead.elapsedMs,observationCaptureMs:lead.captureMs}:{}),
      ...(alert?{alert:alert.kind,...(alert.kind==='detail'?{box:Object.freeze({x:alert.x,y:alert.y,width:alert.width,height:alert.height,changed:alert.changed})}:{})}:{})});
    need(result.status==='stable','watch-unstable');
    need(!result.blocked&&!alert,'watch-detail-change');
    if(known)need(known===id,'watch-alias');
    if(last&&last.visit===visit)need(last.id===id,'watch-unexpected-panel');
    if(!references.has(id)){
      need(references.size<4,'watch-panel-limit');
      need(canAdd(view),'watch-near-duplicate');
      references.set(id,view);
    }else{
      // Even a one-bit difference invisible to both Watch resolutions
      // needs independent evidence. No fuzzy acceptance within a page.
      need(known===id,'watch-unverified-frame');
    }
    return {id,visit,key};
  }
  function accept({id,visit,key},after){
    const final=stamp(after.clean);
    need(references.has(id)&&(!approved.has(final)||approved.get(final)===id),'watch-alias');
    // Normalize only exact frames that passed the pilot's own before/after
    // checks. Never cover a guessed rectangle, a dynamic value or an overlay.
    approved.set(key,id);approved.set(final,id);
    departures.set(id,{key:final,raw:stamp(after.raw)});
    while(approved.size>128)approved.delete(approved.keys().next().value);
    last?.view.detail.fill(0);last?.view.rgba.fill(0);
    last={visit,key:final,id,version:after.version,view:raster(after.clean),atMs:Math.floor(performance.now())};
  }
  return Object.freeze({route,accept,clear,mayPreview,known:png=>approved.has(stamp(png))});
}
module.exports={createPanelWatch};
