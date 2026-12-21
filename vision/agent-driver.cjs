'use strict';

// A reusable bridge for an existing one-click agent on a reversible host.
// Only this bridge holds the actual input capability. The agent sees one
// screenshot and a single-use click tool. No proposal is exposed to it.
const {performance}=require('node:perf_hooks');
const {createHash}=require('node:crypto');
const {isProxy}=require('node:util/types');
const {isDeepStrictEqual}=require('node:util');
const {createBindingLoop,copyBindingView,readBindingGrant,readBindingMemory,openStoredBinding}=require('./bindings.cjs');
const {createGate,scope:hostKey}=require('./stream.cjs');
const {createAgentLoop}=require('./agent-loop.cjs');
const need=(ok,code='invalid-turn')=>{if(!ok)throw Error(code);};
const valid=id=>typeof id==='string'&&id.trim()&&id.length<=1024&&!/[\uD800-\uDFFF]/u.test(id);
function snapshot(frame,bindings){
  const {png,version}=frame;
  need(Buffer.isBuffer(png)&&png.length<=8388608&&
    (valid(version)||Number.isSafeInteger(version)&&version>=0));
  return bindings?{...copyBindingView({png,nodes:frame.nodes}),version}:{png:Buffer.from(png),version};
}
function same(frame,locked){
  if(locked.nodes)need(isDeepStrictEqual(snapshot(frame,true).nodes,locked.nodes));
  need(frame.version===locked.version&&Buffer.isBuffer(frame.png)&&frame.png.equals(locked.png));
}
function point(raw,png){
  need(raw&&typeof raw==='object'&&!isProxy(raw)&&Object.getPrototypeOf(raw)===Object.prototype);
  const d=Object.getOwnPropertyDescriptors(raw);
  need(Reflect.ownKeys(d).length===3&&['op','x','y'].every(k=>d[k]?.enumerable&&Object.hasOwn(d[k],'value')));
  const {op,x,y}=raw;
  need(op==='click'&&Number.isSafeInteger(x)&&x>=0&&x<png.readUInt32BE(16)&&
    Number.isSafeInteger(y)&&y>=0&&y<png.readUInt32BE(20));
  return {op,x,y};
}
function attachPixelAgent(options){return attach(options,false);}
function attach({host,perform,verifyLocal,factorLimit,shadowMatches,auditEvery,sceneLimit,reorder,auto,bindings=false,visualMatch=false,
  memory,goal,visualProfiles,adaptive=false,direct=false,checkOutcome}={},persistPixels,meter,router){
  need(host?.reversibleSurface===true&&typeof host.capture==='function'&&typeof host.act==='function'&&
    typeof perform==='function'&&(verifyLocal===undefined||typeof verifyLocal==='function'),'invalid-driver');
  need(typeof visualMatch==='boolean'&&typeof bindings==='boolean'&&(!bindings||(adaptive===false&&visualProfiles===undefined&&!visualMatch&&!reorder&&!auto&&(sceneLimit??1)===1&&(factorLimit??12)===12)),
    'invalid-binding-mode');
  need(typeof direct==='boolean'&&(!direct||(!bindings&&!persistPixels&&memory===undefined)),'invalid-direct-mode');
  need(checkOutcome===undefined||typeof checkOutcome==='function','invalid-outcome-check');
  const input=view=>bindings?{png:view.png,nodes:view.nodes}:view.png;
  const policy=router?require('./vision-router.cjs'):undefined;
  const locate=router&&Object.hasOwn(router,'locate')?router.locate:undefined;
  const gate=createGate(),make=()=>router?policy.createGoalMemory(router):bindings?createBindingLoop({shadowMatches,auditEvery}):createAgentLoop({factorLimit,shadowMatches,auditEvery,sceneLimit,reorder,auto,visualMatch,visualProfiles,adaptive,direct});
  const stored=memory!==undefined;
  need(!persistPixels||(stored&&adaptive===true&&!bindings&&valid(host.sessionKey)&&valid(goal)),
    'invalid-visual-store');
  const policyTag=(checkOutcome?'reviewed-':'')+(persistPixels?'preview-driver-v1':'binding-driver-v1');
  const contextFor=(key,scope)=>createHash('sha256').update(JSON.stringify(stored?
    [policyTag,key,scope,goal]:[key,scope])).digest('hex');
  // One input history per host authority, shared by all task memories.
  // Bound RAM for opaque tokens. The host still owns durable deduplication.
  const used=router?new Set():null;
  function consume(key,version){
    if(!used)return true;
    const tag=createHash('sha256').update(JSON.stringify([key,version])).digest('hex');
    if(used.has(tag))return false;
    if(used.size>=4096)used.delete(used.values().next().value);
    used.add(tag);return true;
  }
  let loop,serial=0,quarantined=false,previous,activeContext,frozenContext,sourceSession,closed=false,through=0;
  if(persistPixels){
    const scope=id=>activeContext=frozenContext=contextFor(hostKey(host),id);
    return require('./agent-store.cjs').openPreviewJournal(memory,
      {scope,adaptive,shadowMatches,auditEvery,sceneLimit,reorder,auto,visualMatch,visualProfiles,factorLimit},
      ()=>previous?.version).then(worker=>{
      loop=worker;
      through=loop.resume.versionFloor;
      quarantined=loop.resume.locked;
      return storedDriver();
    });
  }else if(stored){
    const config=readBindingMemory(memory);
    need(bindings&&valid(host.sessionKey)&&valid(config.scope)&&valid(goal),'invalid-binding-store');
    activeContext=frozenContext=contextFor(hostKey(host),config.scope);
    loop=openStoredBinding({...config,scope:activeContext,shadowMatches,auditEvery});
    quarantined=loop.resume.locked;
  }else loop=make();
  function finish(abort){
    if(closed)return;
    gate.idle();closed=true;
    if(abort||quarantined)loop.abort();
    else loop.close();
  }
  function forget(){
    gate.idle();loop=make();quarantined=false;previous=activeContext=frozenContext=sourceSession=undefined;
  }
  // The host has switched surfaces and now identifies the destination.
  // Do not transfer a click grant, an account boundary or an input handle.
  function freeze(raw){
    gate.idle();
    const {targetScope,preserveCaptions}=readBindingGrant(raw);
    if(quarantined||frozenContext||!valid(targetScope)||!activeContext||!valid(sourceSession)||
      host.reversibleSurface!==true||host.sessionKey!==sourceSession)return false;
    const target=contextFor(hostKey(host),targetScope);
    if(!loop.freeze({targetScope:target,preserveCaptions}))return false;
    activeContext=frozenContext=target;
    return true;
  }
  function inputLimit(value){
    if(value!==undefined)need(router&&Number.isSafeInteger(value)&&value>0&&value<=1800000&&
      host.guardedInput===true,'invalid-dispatch-options');
    return value;
  }
  function run({scope,goal:requested,allowLocal=false,timeoutMs=60000,dispatchWithinMs,signal}={}){
    need(router?policy.validGoal(requested):requested===undefined||requested===goal,'invalid-driver-goal');
    need(!closed,'binding-store-closed');
    need(valid(scope)&&typeof allowLocal==='boolean'&&(!allowLocal||(!direct&&verifyLocal))&&
      Number.isSafeInteger(timeoutMs)&&timeoutMs>0&&timeoutMs<=1800000,'invalid-driver-options');
    const limit=inputLimit(dispatchWithinMs);
    return gate.exclusive(host,{signal,timeoutMs},job=>step(job,scope,allowLocal,undefined,requested,limit));
  }
  function follow(options){
    need(options?.goal===undefined||(!router&&options.goal===goal),'invalid-driver-goal');
    need(!closed,'binding-store-closed');
    const limit=inputLimit(options?.dispatchWithinMs);
    return require('./vision-follow.cjs').follow({
      host,gate,step:(...args)=>step(...args,limit),split:policy?.split,
      allowed:local=>!local||!direct&&!!verifyLocal,
      blocked:(key,scope)=>quarantined?'needs-reset':
        frozenContext&&frozenContext!==contextFor(key,scope)?'scope-mismatch':null,
      lastVersion:key=>previous?.key===key?previous.version:undefined,
      onPending:()=>{quarantined=true;}
    },options);
  }
  async function step(job,scope,allowLocal,stream,taskGoal,limit){
    const window=limit===undefined?null:require('./dispatch-window.cjs').armDispatch(job,limit);
    let result,dispatch;
    try{
      meter?.begin(job.start);
      result=await execute(window?{...job,guard:window.guard}:job,scope,allowLocal,stream,taskGoal,window);
    }finally{dispatch=window?.close();}
    if(dispatch)result={...result,dispatch};
    return meter?meter.finish(result):result;
  }
  async function execute(job,scope,allowLocal,stream,taskGoal,window){
    let attempted=false,route='none';
    const stop=reason=>({status:attempted&&!window?.expired()?'inspect':'handoff',reason,route,...(direct?{direct:true}:{}),
      attempted,pendingHost:job.pending(),elapsedMs:performance.now()-job.start});
    if(quarantined)return stop('needs-reset');
    const worker=loop;
    try{
      const key=hostKey(host);
      if(stream&&key!==stream.key)return stop('context-changed');
      const check=()=>{
        job.guard();
        need(host.reversibleSurface===true&&key===hostKey(host)&&(!window||host.guardedInput===true));
      };
      const context=contextFor(key,scope);
      if(frozenContext&&context!==frozenContext)return stop('scope-mismatch');
      if(context!==activeContext){worker.discardViews();activeContext=context;}
      if(bindings&&!frozenContext)sourceSession=host.sessionKey;
      const result=await job.io(async()=>{
        check();
        const capture=()=>host.capture({signal:job.signal});
        const pinned=await (meter?meter.phase('captureMs',capture):capture());
        check();
        const before=snapshot(pinned,bindings);
        if(stream){
          const {event,versions}=stream;
          const web=require('./pixel-web.cjs');
          if(router&&web.isPixelHost(host)){
            if(!web.matchesNotice(host,pinned,event,scope,taskGoal))return stop('stale-version');
          }else if(before.version!==event.version&&!web.matchesNotice(host,pinned,event))return stop('stale-version');
          if(versions.has(before.version))return stop('stale-version');
          versions.add(before.version);
          versions.add(event.version);
        }
        if(!consume(key,before.version))return stop('stale-version');
        if(stored)need(Number.isSafeInteger(before.version)&&before.version>0);
        if(persistPixels&&before.version<=through)return stop('stale-version');
        need(!previous||key!==previous.key||before.version!==previous.version);
        let action,after,target,grounding,confirm,selection,acceptedOutcome=null;
        async function press(raw){
          check();
          if(locate){
            // Both routes must pass the current target inventory. Only the
            // teacher supplies a name. A local point cannot be relocated.
            const local=route==='local'?point(raw,before.png):undefined;
            const started=performance.now();
            const resolved=await locate(before,local,local?undefined:raw,job.signal,taskGoal);
            grounding={status:resolved.status,...(meter?{elapsedMs:performance.now()-started}:{})};
            need(resolved.status==='matched');
            target=resolved.target;
            if(Object.hasOwn(resolved,'confirm'))confirm=resolved.confirm;
            action=point(resolved.action,before.png);
          }else action=point(raw,before.png);
          if(bindings)need(before.nodes.filter(n=>n.role==='item'&&!n.selected&&
            action.x>=n.x&&action.x<n.x+n.width&&action.y>=n.y&&action.y<n.y+n.height).length===1);
          same(pinned,before);
          check();
          attempted=true;
          const act=()=>window?window.dispatch(
            commit=>host.act(pinned,{...action},{signal:job.signal,commit}),
            ()=>{same(pinned,before);check();}
          ):host.act(pinned,{...action},{signal:job.signal});
          const next=await (meter?meter.phase('actMs',act):act());
          check();
          after=snapshot(next,bindings);
          if(stream)need(!stream.versions.has(after.version));
          need(consume(key,after.version));
          if(stored)need(Number.isSafeInteger(after.version)&&after.version>before.version);
          need(after.version!==before.version);
          return Buffer.from(after.png);
        }
        async function receipt(ok){
          check();
          need(ok===true&&after&&action);
          // Same independent acceptance condition for both routes. No
          // mechanism, reason or predicted action is disclosed before input.
          if(checkOutcome||confirm){
            const view={before:Buffer.from(before.png),after:Buffer.from(after.png),
              action:{...action},signal:job.signal,...(router?{goal:taskGoal}:{}),
              ...(target?{target:{...target}}:{})};
            const validate=()=>checkOutcome(view);
            let accepted;
            if(confirm){
              selection=await confirm(after,view,check);
              accepted=selection.status==='confirmed';
            }else accepted=await (meter?meter.phase('outcomeMs',validate):validate());
            acceptedOutcome=accepted===true;
            check();need(accepted===true);
          }
          const current=await (meter?meter.phase('receiptMs',capture):capture());
          check();same(current,after);
          previous={key,version:after.version};
          if(persistPixels)through=after.version;
          const proof={verified:true,after:input(after)};
          if(route==='local'&&selection?.ticket)require('./selection-proof.cjs').mark(proof,selection.ticket);
          return proof;
        }
        async function invoke(){
          route='agent';
          let open=true,consumed=false,pending,settled=false,invalid=false;
          function click(raw){
            if(!open||consumed){
              invalid=true;
              throw Error('expired-click');
            }
            consumed=true; // even a synchronous callback in host.act cannot re-enter
            pending=press(raw);
            // Retain the host lock if perform forgot to await its input.
            pending.then(()=>{settled=true;},()=>{invalid=true;});
            return pending;
          }
          let answer;
          try{
            check();
            answer=await perform({png:Buffer.from(before.png),click,signal:job.signal,...(router?{taskGoal}:{})});
          }finally{
            open=false;
            if(pending&&!settled){invalid=true;await pending.catch(()=>{});}
          }
          need(!invalid);
          if(!pending&&answer&&answer.op==='stop'&&Reflect.ownKeys(answer).length===1)
            return {action:{op:'stop'}};
          return {action,...await receipt(answer)};
        }
        async function local({action:choice}){
          route='local';
          const rendered=await press(choice);
          check();
          const ok=await verifyLocal({before:Buffer.from(before.png),after:rendered,
            action:{...action},signal:job.signal,...(router?{goal:taskGoal}:{})});
          return receipt(ok);
        }
        const answer=worker.run({scope:context,version:stored?before.version:++serial,before:input(before),perform:invoke,
          tryLocal:allowLocal?local:undefined},taskGoal);
        if(!locate)return answer;
        const resolved=await answer;
        const reason=grounding&&grounding.status!=='matched'?grounding.status:
          acceptedOutcome===false?(selection?.status??'outcome-rejected'):resolved.reason;
        return {...resolved,reason,grounding:grounding??null,acceptedOutcome,
          ...(selection?{selection:{method:selection.method,status:selection.status,
            indicatorMatched:selection.ticket?.used===true}}:{})};
      });
      check();
      if(result.status==='inspect'||result.status==='stopped'||stored&&(result.locked||result.suspended))quarantined=true;
      return {...result,attempted,pendingHost:false,elapsedMs:performance.now()-job.start};
    }catch(e){
      // Failed capture must not clear an unresolved stop or version floor.
      // A pending operation retains the gate and requires an explicit reset.
      quarantined=attempted||job.pending()||!!window?.expired();
      return stop(job.signal.aborted?job.reason(e):'host-changed');
    }
  }
  function storedDriver(){
    return Object.freeze({run,follow,resume:loop.resume,close:()=>finish(false),abort:()=>finish(true),
      ...(loop.ruleReady?{ruleReady(){gate.idle();return !closed&&!quarantined&&loop.ruleReady();}}:{})});
  }
  if(stored)return storedDriver();
  if(router)return Object.freeze({run,follow,forget,routing:()=>loop.routing()});
  return Object.freeze(bindings?{run,follow,forget,freeze}:{run,follow,forget});
}
module.exports={attachPixelAgent};
Object.defineProperty(module.exports,'attachVisionDriver',{value:attach});
Object.defineProperty(module.exports,'openPixelDriver',{value:options=>attach(options,true)});
