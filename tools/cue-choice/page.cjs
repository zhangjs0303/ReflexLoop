'use strict';
// Optional Playwright adapter. The owner supplies independent render epochs
// and a reversible region grant. No DOM state is read by the learner.
const {isProxy}=require('node:util/types');
const {createPixelPage}=require('./sdk.cjs');
const {createCueRouter}=require('./index.cjs');

function check(value,code='invalid-cue-page'){
  if(!value)throw Object.assign(Error(code),{code});
}
function createCuePageRouter(options){
  check(options&&typeof options==='object'&&!isProxy(options)&&Object.getPrototypeOf(options)===Object.prototype);
  const fields=Object.getOwnPropertyDescriptors(options);
  const allowed=['page','context','reversibleSurface','authority','epoch','awaitChoice','permit',
    'decide','checkOutcome','direct','shadowMatches','auditEvery','readTargets','pauseLocal','cosmetic','variantRecall'];
  for(const k of Reflect.ownKeys(fields)){
    check(allowed.includes(k)&&fields[k].enumerable&&Object.hasOwn(fields[k],'value'));
  }
  const {page,context,reversibleSurface,authority,epoch,awaitChoice,permit,cosmetic,...config}=options;
  check(!Object.hasOwn(fields,'cosmetic')||cosmetic!==undefined&&typeof config.readTargets==='function');
  check([authority,epoch,awaitChoice,permit].every(f=>typeof f==='function')&&reversibleSurface===true);
  let latest=0,pin,saved,closed=false;
  const bridge=createPixelPage({
    page,context,reversibleSurface,authority,cosmetic,
    async authorize({signal}){
      const n=await epoch({page,signal});
      check(Number.isSafeInteger(n)&&n>0&&n>=latest,'invalid-page-epoch');
      latest=n;
      return String(n);
    }
  });
  function publish(shot){
    saved=shot;
    pin=Object.freeze({version:latest,png:Buffer.from(shot.png)});
    return pin;
  }
  function owner(proof){
    check(!closed&&proof===pin&&pin.version===latest&&saved.png.equals(pin.png),'page-pin-expired');
  }
  async function capture({signal}){
    return publish(await bridge.capture({signal}));
  }
  const host={
    context,reversibleSurface,guardedInput:true,
    get sessionKey(){return bridge.sessionKey;},
    capture,
    async next(previous,{signal}){
      owner(previous);
      // This callback must only wait for the next application view.
      // It is not permitted to click, submit, or inspect the future answer.
      await awaitChoice({page,signal});
      signal.throwIfAborted();
      owner(previous);
      return capture({signal});
    },
    async act(previous,action,{signal,commit}){
      owner(previous);
      const allowed=await permit({page,signal,action:Object.freeze({...action})});
      signal.throwIfAborted();owner(previous);
      check(allowed===true,'point-not-permitted');
      // Existing bridge captures again and compares the exact authorized
      // epoch, extent, session and pixels before synchronous commit().
      // Optional paint normalization never permits a hit in that region.
      return publish(await bridge.act(saved,action,{signal,commit}));
    }
  };
  let router;
  try{router=createCueRouter({...config,host},bridge.cosmetic);}
  catch(e){bridge.close();throw e;}
  function release(){pin=saved=undefined;}
  function close(){
    if(closed)return;
    // forget() rejects while a callback owns the page, including after a
    // caller timeout with outstanding host I/O. Do not drop that lock.
    router.forget();
    closed=true;release();bridge.close();
  }
  async function run(request){
    check(!closed,'cue-page-closed');
    const answer=await router.run(request);
    if(!answer.pendingHost)release();
    return answer;
  }
  return Object.freeze({run,counts:router.counts,forget(){router.forget();release();},close,
    ...(cosmetic?{calibrate:bridge.calibrate,motion:bridge.motion}:{})});
}
module.exports={createCuePageRouter};
