'use strict';

// One picker invocation per instance. The browser can still offer a display
// despite the hints. Check the actual track before attaching any pixels.
function createWindowSource({onFrame,onStop}={}){
  if(typeof onFrame!=='function'||typeof onStop!=='function')throw Error('invalid-window-callback');
  let started=false,closed=false,video,stream,track,request,retire;
  let displaySize,decodedSize,lastFrame=-1,lastTime=-1;
  const cleanup=[];
  function listen(target,type,fn){
    target.addEventListener(type,fn);
    cleanup.push(()=>target.removeEventListener(type,fn));
  }
  function safely(fn){try{fn();}catch{}}
  function release(media,original){
    const tracks=new Set();
    if(original)tracks.add(original);
    if(media)safely(()=>media.getTracks().forEach(t=>tracks.add(t)));
    for(const t of tracks)safely(()=>t.stop());
  }
  function stop(reason='user'){
    if(closed)return;
    closed=true;
    for(const clear of cleanup.splice(0))safely(clear);
    if(video){
      if(request!==undefined)safely(()=>video.cancelVideoFrameCallback(request));
      safely(()=>video.pause());
      safely(()=>{video.srcObject=null;});
    }
    release(stream,track);
    video=stream=track=request=undefined;
    retire?.();
    safely(()=>Promise.resolve(onStop(reason)).catch(()=>{}));
  }
  function size(w,h){
    return Number.isSafeInteger(w)&&Number.isSafeInteger(h)&&w>0&&h>0?w+'x'+h:null;
  }
  function valid(){
    if(closed)return false;
    try{
      const list=stream.getTracks();
      if(list.length!==1||list[0]!==track||track.kind!=='video')return stop('window-only');
      const settings=track.getSettings();
      if(settings.displaySurface!=='window')return stop('window-only');
      if(stream.active===false||track.readyState!=='live'||track.enabled===false)return stop('ended');
      if(track.muted)return stop('muted');
      const current=size(settings.width,settings.height);
      if(displaySize&&displaySize!==current)return stop('resized');
      if(current)displaySize=current;
      return true;
    }catch{return stop('window-only');}
  }
  function dimensions(){
    if(!valid())return false;
    const current=size(video.videoWidth,video.videoHeight);
    if(decodedSize&&current!==decodedSize)return stop('resized');
    if(current)decodedSize=current;
    return !!current;
  }
  function next(now,metadata){
    request=undefined;
    if(closed)return;
    try{
      if(video.srcObject!==stream||video.error||video.ended)return stop('video-error');
      if(!dimensions())return stop('video-error');
      const frame=metadata?.presentedFrames;
      if(!Number.isFinite(now)||now<0||!Number.isSafeInteger(frame)||frame<0)
        return stop('video-error');
      if(now>lastTime&&frame>lastFrame){
        lastTime=now;lastFrame=frame;
        const result=onFrame(video,now);
        // Frame consumers are synchronous. Don't queue their unfinished work.
        if(result&&typeof result.then==='function'){
          Promise.resolve(result).catch(()=>{});
          return stop('frame-error');
        }
      }
      if(!closed)request=video.requestVideoFrameCallback(next);
    }catch{stop('frame-error');}
  }
  async function acquire(){
    let granted;
    try{
      const media=globalThis.navigator?.mediaDevices;
      if(typeof media?.getDisplayMedia!=='function'||!globalThis.document)return stop('unsupported');
      video=document.createElement('video');
      if(typeof video.requestVideoFrameCallback!=='function'||typeof video.cancelVideoFrameCallback!=='function')
        return stop('unsupported');
      // No await before the picker. The caller must invoke start() directly
      // in a user gesture. Never retry, request a microphone or pick for them.
      granted=await media.getDisplayMedia({
        video:{displaySurface:'window',frameRate:{ideal:20}},audio:false,
        monitorTypeSurfaces:'exclude',selfBrowserSurface:'exclude',surfaceSwitching:'exclude'
      });
    }catch(err){
      return stop(['NotAllowedError','AbortError'].includes(err?.name)?'denied':'capture-error');
    }
    // The picker has no cancel primitive. Dispose of late grants before
    // creating a playback binding or registering a frame callback.
    if(closed)return release(granted);
    try{
      stream=granted;
      track=stream.getTracks()[0];
      if(!valid())return;
      listen(stream,'inactive',()=>stop('ended'));
      listen(stream,'addtrack',()=>stop('window-only'));
      listen(stream,'removetrack',()=>stop('ended'));
      listen(track,'ended',()=>stop('ended'));
      listen(track,'mute',()=>stop('muted'));
      listen(video,'ended',()=>stop('ended'));
      listen(video,'error',()=>stop('video-error'));
      listen(video,'resize',dimensions);
      video.muted=true;video.playsInline=true;
      video.srcObject=stream;
      request=video.requestVideoFrameCallback(next);
      await video.play();
      if(!closed)valid();
    }catch{stop('video-error');}
  }
  function start(){
    if(started||closed)return Promise.resolve();
    started=true;
    const stopped=new Promise(resolve=>{retire=resolve;});
    return Promise.race([stopped,acquire()]).catch(()=>stop('capture-error'));
  }
  return Object.freeze({start,stop});
}
if(typeof module==='object'&&module.exports)module.exports={createWindowSource};
