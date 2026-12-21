'use strict';

// Only a caller-owned isolated reversible preview, with one CSS pixel per
// input unit. No DOM, origin, URL, task state or control metadata is read.
// Playwright cannot atomically lock a screenshot and a later mouse event.
// authorize MUST attest exclusive input and freeze the final frame through
// dispatch, including hover effects. Never grant arbitrary sites or irreversible
// actions. A new token must denote every change of authority or meaning.
// Optional authority() supplies a synchronous account/permission generation
// independent of individual render tokens. Rotate on every account switch,
// including when returning to an account between observations.
// recurringPaint additionally requires a stable interaction epoch from the
// application. Only cosmetic paint may vary across captures within an epoch.
// Advance it on every meaningful change, including every accepted click.
// If the application cannot provide these guarantees, withhold authorization.
const {createHmac,randomBytes}=require('node:crypto');
const {isProxy,isPromise}=require('node:util/types');
const {rasterOf}=require('./highlight.cjs');
const holders=new WeakSet();
// A notice identifies one authorized render epoch, not a locator.
const matchers=new WeakMap();
function matchesNotice(host,pinned,notice,scope,goal){
  return matchers.get(host)?.(pinned,notice,scope,goal)===true;
}
const isPixelHost=host=>matchers.has(host);
const fail=code=>Object.assign(Error(code),{code});
const need=(b,code)=>{if(!b)throw fail(code);};
const valid=s=>typeof s==='string'&&s.trim()===s&&s.length>0&&s.length<=512&&
  !/[\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/u.test(s);
const safe=(s,max)=>typeof s==='string'&&s.trim()===s&&s.length>0&&s.length<=max&&
  !/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(s);
const copy=bytes=>{const out=Buffer.alloc(bytes.length);out.set(bytes);return out;};
function values(object,keys,reason){
  need(object&&typeof object==='object'&&!isProxy(object)&&Object.getPrototypeOf(object)===Object.prototype,reason);
  const props=Object.getOwnPropertyDescriptors(object);
  need(Reflect.ownKeys(props).length===keys.length&&
    keys.every(k=>props[k]?.enumerable&&Object.hasOwn(props[k],'value')),reason);
  return keys.map(k=>props[k].value);
}
function click(action,width,height){
  const code='invalid-pixel-action';
  const [op,x,y]=values(action,['op','x','y'],code);
  need(op==='click'&&Number.isSafeInteger(x)&&x>=0&&x<width&&
    Number.isSafeInteger(y)&&y>=0&&y<height,code);
  return {x,y};
}
function match(old,expected){
  const code='invalid-pixel-snapshot';
  need(old&&expected===old.frame,code);
  const [png,version]=values(expected,['png','version'],code);
  need(png===old.published&&version===old.version&&Buffer.compare(old.bytes,png)===0,code);
}

function createPixelPage({page,context,reversibleSurface,authorize,authority,recurringPaint=false}={}){
  need(reversibleSurface===true&&valid(context)&&typeof authorize==='function'&&typeof recurringPaint==='boolean'&&
    (authority===undefined||typeof authority==='function')&&
    ['screenshot','viewportSize','mainFrame','isClosed','on','off'].every(k=>typeof page?.[k]==='function')&&
    typeof page?.mouse?.click==='function'&&!page.isClosed(),'bad-pixel-page');
  need(!holders.has(page),'pixel-page-busy');
  let busy=false,closed=false,last=null,serial=0;
  const key=randomBytes(32);
  const mac=()=>createHmac('sha256',key);
  const session=()=>mac().update(JSON.stringify([context,serial])).digest('hex');
  let sessionKey=session(),main=page.mainFrame(),owner,reading=false;
  need(main,'bad-pixel-page');
  function currentSession(){
    if(!authority||closed)return sessionKey;
    const code='pixel-authority-denied';
    need(!reading,code);
    reading=true;
    try{
      const next=authority();
      // Reject asynchronous results synchronously, including rejected promises.
      if(isPromise(next))Promise.prototype.catch.call(next,()=>{});
      need(!closed&&safe(next,512),code);
      if(next!==owner){
        owner=next;last=null;serial++;sessionKey=session();
      }
      return sessionKey;
    }catch{
      // A later valid response cannot revive this identity or its last frame.
      owner=undefined;last=null;sessionKey=null;
      throw fail(code);
    }finally{reading=false;}
  }
  currentSession();
  function changed(){
    last=null;serial++;sessionKey=session();main=page.mainFrame();
  }
  function close(){
    if(closed)return;
    closed=true;last=null;sessionKey=null;
    for(const [event,listener] of listeners)page.off(event,listener);
    if(!busy)holders.delete(page);
  }
  const listeners=[...['framenavigated','frameattached','framedetached'].map(s=>[s,changed]),
    ...['close','crash','popup','dialog','download'].map(s=>[s,close])];
  holders.add(page);
  try{for(const [event,listener] of listeners)page.on(event,listener);}
  catch{close();throw fail('bad-pixel-page');}

  async function run(write,expected,action,signal,commit){
    need(!busy,'pixel-page-busy');
    busy=true;
    let sent=false;
    try{
      const epoch=currentSession(),old=last;
      last=null; // Single use even on malformed, stale, cancelled or rejected requests.
      need(signal===undefined||signal instanceof AbortSignal,'bad-signal');
      need(commit===undefined||(write&&typeof commit==='function'),'invalid-pixel-commit');
      const alive=()=>{
        signal?.throwIfAborted();
        need(!closed&&!page.isClosed(),'pixel-page-closed');
        need(epoch===currentSession()&&main===page.mainFrame(),'pixel-navigation');
      };
      alive();
      const {width,height}=page.viewportSize()??{};
      need(Number.isSafeInteger(width)&&Number.isSafeInteger(height)&&width>0&&height>0&&
        width<=8192&&height<=8192&&width*height<=8388608,'bad-pixel-viewport');
      function guard(){
        alive();
        const v=page.viewportSize();
        need(v?.width===width&&v.height===height,'pixel-viewport-changed');
      }
      async function grant(){
        guard();
        let answer;
        try{answer=await authorize({page,signal});}catch{throw fail('pixel-grant-denied');}
        guard();need(valid(answer),'pixel-grant-denied');
        return answer;
      }
      async function observe(prior,compare){
        const token=await grant();
        guard();
        if(compare)need(token===prior.token,'pixel-grant-changed');
        let image;
        try{
          image=await page.screenshot({type:'png',scale:'css',fullPage:false,caret:'initial'});
        }catch{throw fail('pixel-capture-failed');}
        guard();
        need(Buffer.isBuffer(image)&&image.length>=45&&image.length<=8388608,'bad-png');
        const bytes=copy(image);
        const same=prior&&prior.bytes.equals(bytes);
        if(compare)need(same,'pixel-image-changed');
        // Reuse validation only for byte-identical previously decoded PNGs.
        const size=same?prior:rasterOf(bytes);
        need(size.width===width&&size.height===height,'pixel-scale-mismatch');
        // Relax only the version presented to the learner. The fresh, exact
        // byte comparison immediately before mouse dispatch is mandatory.
        const version=recurringPaint
          ?mac().update(JSON.stringify([epoch,token,width,height])).digest('hex')
          :mac().update(JSON.stringify([epoch,token])).update(bytes).digest('hex');
        need(await grant()===token,'pixel-grant-changed');
        guard();
        return {bytes,token,version,width,height};
      }
      if(write){
        match(old,expected);
        const {x,y}=click(action,width,height);
        const current=await observe(old,true);
        guard();match(old,expected);
        need(old.version===current.version,'pixel-image-changed');
        const again=click(action,width,height);
        need(x===again.x&&y===again.y,'invalid-pixel-action');
        if(authority)alive();
        // The optional dispatch gate gets no pixels or action and owns no
        // input. Never await between its decision and issuing the click.
        if(commit!==undefined){
          const approved=commit();
          if(isPromise(approved))Promise.prototype.catch.call(approved,()=>{});
          need(approved===true,'pixel-commit-denied');
          signal?.throwIfAborted();
          need(!closed&&epoch===sessionKey,'pixel-navigation');
        }
        sent=true;
        await page.mouse.click(x,y);
        guard();
      }
      const result=await observe(old,false);
      guard();
      if(write&&recurringPaint)need(result.token!==old.token,'pixel-input-unconfirmed');
      const published=copy(result.bytes),frame={png:published,version:result.version};
      last={...result,published,frame};
      return frame;
    }catch(e){
      // An input already handed to the browser cannot be rolled back or
      // retried automatically, even on abort or missing readback.
      if(sent)throw fail('pixel-input-unconfirmed');
      if(signal instanceof AbortSignal)signal.throwIfAborted();
      throw e;
    }finally{
      busy=false;
      if(closed)holders.delete(page);
    }
  }
  // One token per new item, even for pixel-identical items. Neither this
  // notice nor its ID can replace capture or the exact pre-click check.
  const stamp=(id,token,allowLocal)=>'ready-'+mac().update(
    JSON.stringify(['ready-v1',sessionKey,id,token,allowLocal])).digest('hex');
  const taskStamp=(scope,goal,id,token,allowLocal)=>'task-'+mac().update(
    JSON.stringify(['task-v1',sessionKey,scope,goal,id,token,allowLocal])).digest('hex');
  function notice(input){
    const code='invalid-pixel-notice';
    const [id,token,allowLocal]=values(input,['id','token','allowLocal'],code);
    need(!closed&&valid(id)&&valid(token)&&typeof allowLocal==='boolean',code);
    currentSession();
    return Object.freeze({id,version:stamp(id,token,allowLocal),allowLocal});
  }
  function task(input){
    const code='invalid-pixel-task';
    const [scope,goal,id,token,allowLocal]=values(input,['scope','goal','id','token','allowLocal'],code);
    need(!closed&&safe(scope,1024)&&safe(goal,1000)&&safe(id,512)&&safe(token,512)&&
      typeof allowLocal==='boolean',code);
    currentSession();
    const version=taskStamp(scope,goal,id,token,allowLocal);
    return Object.freeze({goal,notice:Object.freeze({id,version,allowLocal})});
  }
  const host={context,notice,task,reversibleSurface:true,get sessionKey(){return currentSession();},
    capture:({signal,commit}={})=>run(false,null,null,signal,commit),
    act:(before,action,{signal,commit}={})=>run(true,before,action,signal,commit),close};
  Object.defineProperty(host,'guardedInput',{value:true});
  Object.freeze(host);
  matchers.set(host,(pinned,{id,version,allowLocal},scope,goal)=>{
    currentSession();
    if(closed||!last||last.frame!==pinned)return false;
    if(goal===undefined)return version===stamp(id,last.token,allowLocal);
    return safe(scope,1024)&&safe(goal,1000)&&version===taskStamp(scope,goal,id,last.token,allowLocal);
  });
  return host;
}
module.exports={createPixelPage};
Object.defineProperty(module.exports,'matchesNotice',{value:matchesNotice});
Object.defineProperty(module.exports,'isPixelHost',{value:isPixelHost});
