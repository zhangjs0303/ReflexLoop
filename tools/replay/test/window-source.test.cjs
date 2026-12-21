'use strict';
// Exercise the exact inline script with fake browser primitives only.
// No picker, display, app, permissions, network or browser process involved.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const script=readFileSync(require.resolve('../window-source.cjs'),'utf8');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function fakeTrack(kind='video'){
  return Object.assign(new EventTarget(),{
    kind,enabled:true,muted:false,readyState:'live',stops:0,
    settings:{displaySurface:'window',width:800,height:600},
    getSettings(){return this.settings;},
    stop(){this.stops++;this.readyState='ended';}
  });
}
function setup({onFrame,onStop}={}){
  const track=fakeTrack(),frames=[],reasons=[],calls=[],pending=new Map();
  const stream=Object.assign(new EventTarget(),{
    active:true,tracks:[track],getTracks(){return this.tracks.slice();}
  });
  let token=0,release,deny;
  const grant=new Promise((resolve,reject)=>{release=resolve;deny=reject;});
  const video=Object.assign(new EventTarget(),{
    srcObject:null,videoWidth:800,videoHeight:600,plays:0,pauses:0,
    play(){this.plays++;return Promise.resolve();},pause(){this.pauses++;},
    requestVideoFrameCallback(fn){pending.set(++token,fn);return token;},
    cancelVideoFrameCallback(id){pending.delete(id);}
  });
  const mediaDevices={getDisplayMedia(options){calls.push(options);return grant;}};
  const context={document:{createElement(tag){assert.equal(tag,'video');return video;}},navigator:{mediaDevices}};
  runInNewContext(script,context);
  assert.deepEqual(Object.keys(context),['document','navigator','createWindowSource']);
  const source=context.createWindowSource({
    onFrame(...args){frames.push(args);return onFrame?.(...args);},
    onStop(...args){reasons.push(args);return onStop?.(...args);}
  });
  const allow=async()=>{const ready=source.start();release(stream);await ready;};
  function send(now=123.5,count=1){
    assert.equal(pending.size,1);
    const [[id,fn]]=pending;
    pending.delete(id);
    fn(now,{presentedFrames:count});
  }
  function stopped(reason){
    assert.deepEqual(reasons,[[reason]]);
    assert.equal(video.srcObject,null);assert.equal(pending.size,0);
    for(const t of new Set([...stream.tracks,track]))assert.equal(t.stops,1);
    source.stop('second');
    assert.deepEqual(reasons,[[reason]]);
  }
  return {track,video,stream,frames,reasons,calls,pending,mediaDevices,source,allow,send,deny,release,stopped};
}

test('single picker on synchronous start, one window, no duplicate frames, no restart or leaked callbacks',async()=>{
  const f=setup();
  assert.equal(f.calls.length,0);
  const ready=f.source.start();
  assert.equal(f.calls.length,1);
  assert.deepEqual(JSON.parse(JSON.stringify(f.calls[0])),{
    video:{displaySurface:'window',frameRate:{ideal:20}},audio:false,
    monitorTypeSurfaces:'exclude',selfBrowserSurface:'exclude',surfaceSwitching:'exclude'
  });
  await f.source.start();
  f.release(f.stream);await ready;
  assert.ok(f.video.muted&&f.video.playsInline);
  assert.equal(f.video.srcObject,f.stream);assert.equal(f.video.plays,1);
  f.send(10.5,1);f.send(15,1);f.send(14,0);f.send(50.5,4);
  assert.deepEqual(f.frames.map(([v,now,...more])=>[v===f.video,now,more.length]),
    [[true,10.5,0],[true,50.5,0]]);
  const late=[...f.pending.values()][0];
  f.source.stop();
  late(130,{presentedFrames:10});
  f.track.dispatchEvent(new Event('ended'));
  await f.source.start();
  assert.equal(f.video.pauses,1);assert.equal(f.calls.length,1);assert.equal(f.frames.length,2);
  f.stopped('user');
});

test('screen, tab, unknown surface, audio, additional tracks and inactive grants never reach a video',async()=>{
  for(const [edit,reason='window-only'] of [
    [f=>{f.track.settings.displaySurface='monitor';}],
    [f=>{f.track.settings.displaySurface='browser';}],
    [f=>{delete f.track.settings.displaySurface;}],
    [f=>{f.track.getSettings=()=>{throw Error('private title');};}],
    [f=>{f.track.kind='audio';}],
    [f=>{f.stream.tracks.push(fakeTrack('audio'));}],
    [f=>{f.stream.tracks.push(fakeTrack());}],
    [f=>{f.track.readyState='ended';},'ended'],
    [f=>{f.track.muted=true;},'muted'],
    [f=>{f.stream.active=false;},'ended']
  ]){
    const f=setup();edit(f);await f.allow();
    assert.equal(f.video.plays,0);assert.equal(f.frames.length,0);f.stopped(reason);
  }
});

test('cancelling before permission releases every late track without binding the stream',async()=>{
  const f=setup();
  f.stream.tracks.push(fakeTrack('audio'));
  const ready=f.source.start();
  f.source.stop('hidden');await ready;
  assert.equal(f.video.plays,0);assert.equal(f.track.stops,0);
  f.release(f.stream);await tick();f.stopped('hidden');
  assert.equal(f.frames.length,0);assert.equal(f.video.plays,0);
  const g=setup();
  g.source.stop('expired');await g.source.start();
  assert.equal(g.calls.length,0);assert.deepEqual(g.reasons,[['expired']]);
});

test('unsupported, denied and failed picker callbacks never relay an exception or retry',async()=>{
  for(const unsupported of [f=>{delete f.mediaDevices.getDisplayMedia;},
    f=>{delete f.video.requestVideoFrameCallback;}]){
    const f=setup();unsupported(f);await f.source.start();
    assert.equal(f.calls.length,0);assert.deepEqual(f.reasons,[['unsupported']]);
  }
  for(const name of ['NotAllowedError','AbortError','NotReadableError']){
    const f=setup({onStop(){throw Error('stop callback');}});
    const ready=f.source.start();
    f.deny(Object.assign(Error('private title'),{name}));
    await ready;await f.source.start();
    assert.equal(f.calls.length,1);
    assert.deepEqual(f.reasons,[[name==='NotReadableError'?'capture-error':'denied']]);
  }
});

test('any source change, loss of video or dimension change makes the next frame ineligible',async()=>{
  for(const [edit,reason] of [
    [f=>{f.track.settings.displaySurface='monitor';},'window-only'],
    [f=>{f.stream.tracks=[fakeTrack()];},'window-only'],
    [f=>{f.track.muted=true;},'muted'],
    [f=>{f.track.enabled=false;},'ended'],
    [f=>{f.track.readyState='ended';},'ended'],
    [f=>{f.stream.active=false;},'ended'],
    [f=>{f.video.videoHeight++;},'resized'],
    [f=>{f.track.settings.width++;},'resized'],
    [f=>{f.video.srcObject=null;},'video-error']
  ]){
    const f=setup();await f.allow();f.send();edit(f);f.send(222,2);
    assert.equal(f.frames.length,1);f.stopped(reason);
  }
});

test('stop events retire all tracks before a subsequent frame can arrive',async()=>{
  for(const [object,type,reason] of [
    ['stream','inactive','ended'],['stream','addtrack','window-only'],['stream','removetrack','ended'],
    ['track','mute','muted'],['track','ended','ended'],['video','error','video-error'],
    ['video','ended','ended'],['video','resize','resized']
  ]){
    const f=setup();await f.allow();f.send();
    if(type==='addtrack')f.stream.tracks.push(fakeTrack('audio'));
    if(type==='removetrack')f.stream.tracks=[];
    if(type==='resize')f.video.videoWidth++;
    f[object].dispatchEvent(new Event(type));
    assert.equal(f.frames.length,1);f.stopped(reason);
  }
});

test('playback failures, cancellation during play and throwing or async consumers all clear the stream',async()=>{
  const f=setup();f.video.play=()=>Promise.reject(Error('private title'));
  await f.allow();f.stopped('video-error');
  const g=setup();let reject;
  g.video.play=()=>new Promise((_,fail)=>{reject=fail;});
  const ready=g.allow();await tick();g.source.stop('hidden');await ready;
  reject(Error('late rejection'));await tick();g.stopped('hidden');
  for(const onFrame of [()=>{throw Error('private title');},()=>Promise.reject(Error('unexpected async'))]){
    const h=setup({onFrame,onStop:()=>Promise.reject(Error('cleanup error'))});
    await h.allow();h.send();await tick();h.stopped('frame-error');
  }
  const i=setup({onFrame(){i.source.stop();}});
  await i.allow();i.send();i.stopped('user');
});
