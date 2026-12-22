'use strict';
// The upstream agent supplies an explicit desired state. The observer never
// toggles for exploration. Only two naturally occurring, reviewed inverse
// transitions and a separate reviewed transfer can enable a local action.
const {isProxy,isPromise}=require('node:util/types');
const {performance}=require('node:perf_hooks');
const {setTimeout:pause}=require('node:timers/promises');
const {createHash}=require('node:crypto');
const frameKey=png=>createHash('sha256').update(png).digest('hex');
const {createGate,scope,armDispatch}=require('./sdk.cjs');
const {frameScope}=require('./frame-scope.cjs');
const {learnSwitchMap,textKey}=require('./switch-map.cjs');
const {isDeepStrictEqual}=require('node:util');
const need=(ok,code='invalid-switch-request')=>{if(!ok)throw Object.assign(Error(code),{code});};
function fields(value,keys,code){
  need(value&&!isProxy(value)&&Object.getPrototypeOf(value)===Object.prototype,code);
  const attrs=Object.getOwnPropertyDescriptors(value),out=Object.create(null);
  for(const key of Reflect.ownKeys(attrs)){
    const d=attrs[key];
    need(keys.includes(key)&&d.enumerable&&Object.hasOwn(d,'value'),code);
    out[key]=d.value;
  }
  return out;
}
function pin(view,frames){
  const {png,version}=fields(view,['png','version'],'invalid-switch-capture');
  need(!isProxy(png)&&Buffer.isBuffer(png)&&!(png.buffer instanceof SharedArrayBuffer)&&
    png.length>=45&&png.length<=8388608&&
    ((typeof version==='string'&&version.trim().length>0&&version.length<=512)||
     (Number.isSafeInteger(version)&&version>=1)),'invalid-switch-capture');
  const raw=Buffer.from(png);
  return {raw,version,...frames.clean(raw)};
}
function same(frame,saved){
  need(frame.version===saved.version&&Buffer.isBuffer(frame.png)&&saved.raw.equals(frame.png),
    'switch-frame-changed');
}
function point(reply,shot){
  const code='invalid-switch-decision';
  const {op,x,y}=fields(reply,['op','x','y'],code);
  need(op!=='stop','teacher-declined');
  need(op==='click'&&Number.isSafeInteger(x)&&x>=0&&x<shot.width&&
    Number.isSafeInteger(y)&&y>=0&&y<shot.height,code);
  return Object.freeze({op,x,y});
}
const inside=(point,r)=>r.x<=point.x&&point.x<r.x+r.width&&r.y<=point.y&&point.y<r.y+r.height;
const center=r=>Object.freeze({op:'click',x:r.x+(r.width>>1),y:r.y+(r.height>>1)});
const apart=(a,b)=>a.x+a.width<=b.x||b.x+b.width<=a.x||a.y+a.height<=b.y||b.y+b.height<=a.y;
const separate=(rows,area)=>!area||rows.every(r=>apart(r,area)&&apart(r.label,area));
const controls=rows=>Object.freeze(rows.map(({x,y,width,height,text})=>Object.freeze({text,x,y,width,height})));
function createSwitchPilot(options){
  const config=fields(options,['host','decide','review','recognize','permit','readState','pairedMarks','surfaceKey','watchVisit','returnLease','edgeTolerance','learnFromPeers','memory','alwaysAsk'],'invalid-switch-pilot');
  const {host,decide,review,recognize,permit,readState,pairedMarks=false,surfaceKey,watchVisit,returnLease,edgeTolerance=false,learnFromPeers=false,memory,alwaysAsk=false}=config;
  need(typeof learnFromPeers==='boolean'&&(!learnFromPeers||pairedMarks===true),'invalid-switch-pilot');
  need(typeof edgeTolerance==='boolean'&&(!edgeTolerance||pairedMarks===true),'invalid-switch-pilot');
  const observing=Object.hasOwn(config,'readState');
  need(typeof pairedMarks==='boolean'&&(!pairedMarks||observing&&!host?.cosmetic),'invalid-switch-pilot');
  need(watchVisit===undefined||marksEnabled(),'invalid-switch-pilot');
  function marksEnabled(){
    return pairedMarks&&surfaceKey===undefined&&!isProxy(watchVisit)&&typeof watchVisit==='function';
  }
  // Owner-only matched control. Share the visual locator and vetoes,
  // including transfer to a new layout, but never act on a local state.
  need(typeof alwaysAsk==='boolean'&&(!alwaysAsk||marksEnabled()&&observing),'invalid-switch-pilot');
  const panels=watchVisit?require('./watch-panels.cjs').createPanelWatch():null;
  need(returnLease===undefined||panels&&typeof returnLease==='function'&&!isProxy(returnLease),'invalid-return-lease');
  // Only the owner can attest that a reversible surface has finished
  // rendering and is reserved for this request. Never accept this from
  // the planner. A signal is consumed once, including on failed visits.
  const spent=new WeakSet();
  const aborted=Object.getOwnPropertyDescriptor(AbortSignal.prototype,'aborted').get;
  function readLease(visit){
    const value=returnLease();
    if(value===undefined)return;
    if(isPromise(value)){
      Promise.prototype.catch.call(value,()=>{});need(false,'invalid-return-lease');
    }
    const code='invalid-return-lease';
    const lease=fields(value,['visit','signal'],code);
    need(lease.visit===visit&&lease.signal instanceof AbortSignal&&!isProxy(lease.signal),code);
    let lost;
    try{lost=aborted.call(lease.signal);}catch{need(false,code);}
    need(!lost,'return-lease-revoked');
    return lease.signal;
  }
  const keyed=!!(panels||surfaceKey);
  const marks=pairedMarks?require('./marked-map.cjs'):null;
  need(surfaceKey===undefined||marks&&typeof surfaceKey==='function'&&!isProxy(surfaceKey),'invalid-switch-pilot');
  need(!observing||!Object.hasOwn(config,'decide')&&!Object.hasOwn(config,'review'),'invalid-switch-pilot');
  const teacher=observing?[readState]:[decide,review];
  need(host?.reversibleSurface===true&&host.guardedInput===true&&typeof host.sessionKey==='string'&&
    host.sessionKey.length>0&&[host.capture,host.act,...teacher,recognize,permit].every(
      f=>!isProxy(f)&&typeof f==='function'),'invalid-switch-pilot');
  const gate=createGate(),owner=scope(host);
  let evidence,prepared,acceptedVisit,pending,model,stateB,suspended,active=false,blocked=false,closed=false;
  let save,restoring=false;
  if(memory!==undefined){
    need(panels&&observing,'invalid-indicator-host');
    const store=require('./indicator-store.cjs').checkout(memory,edgeTolerance,learnFromPeers);
    save=store.save;
    if(store.shape){
      model=marks.restore(store.shape);
      stateB=true;restoring=true;
    }
  }
  const totals={decisions:0,reviews:0,accepted:0,localChanges:0,localSkips:0,shadows:0};
  function clear(){
    if(pending){pending.start.fill(0);pending.end.fill(0);}
    model?.close();
    evidence=prepared=acceptedVisit=pending=model=stateB=suspended=undefined;active=restoring=false;
  }
  const stage=()=>closed?'closed':blocked?'inspect':suspended?'suspended':active?'active':restoring?'recheck':model?'shadow':pending?'observed':'cold';
  function forget(){gate.idle();clear();panels?.clear();blocked=false;}
  function close(){forget();closed=true;}
  function saveAndClose(){
    gate.idle();
    try{
      need(save&&!closed&&active&&!blocked&&!suspended&&!prepared&&!evidence&&!restoring&&
        scope(host)===owner&&host.guardedInput===true&&host.reversibleSurface===true&&
        watchVisit()===acceptedVisit,'indicator-not-saveable');
      save(model.template(stateB));
      return Object.freeze({saved:true});
    }finally{close();}
  }
  // Read-only lead-in. The caller can interrupt the pause, never inject
  // a frame or timestamp. The private evidence belongs to one pilot.
  function observeVisit(options={}){
    const {until,signal,maxFrames=12,timeoutMs=3000,readLayout=false}=fields(options,
      ['until','signal','maxFrames','timeoutMs','readLayout']);
    need(typeof readLayout==='boolean'&&(!readLayout||require('./pixel-labels.cjs').isPixelLabels(recognize)),
      'invalid-early-layout');
    need(panels&&!closed&&until instanceof AbortSignal&&Number.isSafeInteger(maxFrames)&&
      maxFrames>=1&&maxFrames<=24&&Number.isSafeInteger(timeoutMs)&&timeoutMs>=1&&timeoutMs<=10000,
      'invalid-visit-observer');
    return gate.exclusive(host,{timeoutMs,signal},async job=>{
      evidence=undefined;
      let count=0,captureMs=0,layoutMs=0,visit,key,version,bind;
      const times=[];
      const stats=()=>({samples:count,captureMs,layoutMs,elapsedMs:performance.now()-job.start});
      function check(){
        job.guard();
        need(!closed&&!blocked&&!prepared&&!suspended&&!pending&&!restoring&&
          host.guardedInput===true&&host.reversibleSurface===true&&!host.cosmetic&&scope(host)===owner,
          'visit-observation-unavailable');
        const live=watchVisit();
        need(Number.isSafeInteger(live)&&live>=0&&(acceptedVisit===undefined||live>acceptedVisit),
          'watch-invalid-visit');
        visit??=live;
        need(visit===live,'watch-visit-changed');
      }
      try{
        if(blocked)return Object.freeze({status:'inspect',reason:'needs-reset',...stats()});
        check();
        while(count<maxFrames&&!until.aborted){
          if(count){
            const waking=new AbortController(),wake=()=>waking.abort();
            until.addEventListener('abort',wake,{once:true});
            job.signal.addEventListener('abort',wake,{once:true});
            try{await pause(Math.max(0,90-(performance.now()-times.at(-1))),undefined,{signal:waking.signal});}
            catch(e){if(!waking.signal.aborted)throw e;}
            finally{until.removeEventListener('abort',wake);job.signal.removeEventListener('abort',wake);}
            check();
            if(until.aborted)break;
          }
          const start=performance.now();
          // A command already queued in this same turn wins without
          // starting a redundant screenshot.
          const skip=Symbol();
          const shot=await job.io(()=>until.aborted?skip:host.capture({signal:job.signal}));
          check();
          if(shot===skip)break;
          const at=Math.floor(performance.now());
          if(times.length&&at-times.at(-1)>250){times.length=0;bind=undefined;}
          times.push(at);
          const frames=frameScope();
          try{
            const sample=pin(shot,frames);
            same(shot,sample);
            const digest=frameKey(sample.raw);
            key??=digest;version??=sample.version;
            need(key===digest&&version===sample.version,'visit-frame-changed');
            captureMs+=performance.now()-start;count++;
            // Start only after two matching samples and only with a local
            // pixel reader. No target, grant or destination ID is available.
            if(count===2&&times.length===2&&readLayout&&active&&!until.aborted&&panels.mayPreview(sample.clean)){
              const from=performance.now();
              try{
                bind=await job.io(()=>model.preview(sample.clean,{guard:check,signal:job.signal,recognize}));
              }finally{layoutMs=performance.now()-from;}
            }
          }finally{frames.close();}
          check();
        }
        if(!count)return Object.freeze({status:'empty',...stats()});
        const ticket=Object.freeze({});
        evidence={ticket,visit,key,version,times,bind,...stats()};
        return Object.freeze({status:'observed',ticket,...stats()});
      }catch(e){
        if(job.pending())blocked=true;
        return Object.freeze({status:blocked?'inspect':'handoff',reason:job.reason(e),
          pendingHost:job.pending(),...stats()});
      }
    });
  }
  function prepare(options={}){
    const {timeoutMs=30000,signal,maxAgeMs=3000}=fields(options,['timeoutMs','signal','maxAgeMs']);
    need(panels&&Number.isSafeInteger(maxAgeMs)&&maxAgeMs>=1&&maxAgeMs<=10000,'invalid-panel-preparation');
    return execute({timeoutMs,signal},maxAgeMs);
  }
  function run(request){return execute(request);}
  function runPlanned(options){
    const {decide:planner,revision,expectedLabels,readLabels,checkSource,visitTicket,earlyLayout=false,parallelReview=false,overlap=true,
      signal,timeoutMs,dispatchWithinMs,allowLocal}=fields(options,['decide','revision','expectedLabels','readLabels',
        'checkSource','visitTicket','earlyLayout','parallelReview','overlap','signal','timeoutMs','dispatchWithinMs','allowLocal']);
    need(panels&&typeof overlap==='boolean'&&[planner,revision].every(f=>!isProxy(f)&&typeof f==='function'),
      'invalid-goal-planner');
    need(typeof earlyLayout==='boolean'&&(!earlyLayout||require('./pixel-labels.cjs').isPixelLabels(recognize)),
      'invalid-early-layout');
    need(readLabels===undefined||typeof readLabels==='function'&&!isProxy(readLabels)&&
      expectedLabels===undefined&&checkSource!==undefined,'invalid-goal-labels');
    need(checkSource===undefined||(expectedLabels!==undefined||readLabels!==undefined)&&
      typeof checkSource==='function'&&!isProxy(checkSource),'invalid-source-check');
    need(typeof parallelReview==='boolean'&&(!parallelReview||checkSource&&overlap),'invalid-parallel-review');
    const labels=expectedLabels===undefined?undefined:labelList(expectedLabels);
    return execute({signal,timeoutMs,dispatchWithinMs,allowLocal},undefined,
      {decide:planner,revision,overlap,labels,readLabels,checkSource,earlyLayout,parallelReview,visitTicket});
  }
  function labelList(names){
    need(!isProxy(names)&&Array.isArray(names)&&names.length>=2&&names.length<=16&&observing,'invalid-goal-labels');
    const labels=Array.from({length:names.length},(_,i)=>Object.getOwnPropertyDescriptor(names,i)?.value);
    need(new Set(labels.map(s=>textKey(s).toLowerCase())).size===labels.length,'invalid-goal-labels');
    return labels.sort();
  }
  function execute(request,preparationAge,plan){
    const preparing=preparationAge!==undefined;
    let {text,on,allowLocal=false,transferMode,timeoutMs=30000,dispatchWithinMs=timeoutMs,signal}=fields(
      request,['text','on','allowLocal','transferMode','signal','timeoutMs','dispatchWithinMs']);
    if(!preparing&&!plan)textKey(text);
    // A transfer-only request may bind layouts, never add a training example.
    // Both modes require the same activated, authorized pixel locator.
    need(transferMode===undefined||marks&&observing&&allowLocal&&
      (transferMode==='teacher'||transferMode==='local'),'invalid-transfer-mode');
    need(!alwaysAsk||transferMode===undefined,'invalid-transfer-mode');
    const allowLayout=allowLocal||alwaysAsk;
    const forceTeacher=transferMode==='teacher';
    need(!closed&&(preparing||plan||typeof on==='boolean')&&typeof allowLocal==='boolean'&&
      Number.isSafeInteger(timeoutMs)&&timeoutMs>=1&&timeoutMs<=1800000&&
      Number.isSafeInteger(dispatchWithinMs)&&dispatchWithinMs>=1&&dispatchWithinMs<=timeoutMs);
    return gate.exclusive(host,{timeoutMs,signal},async job=>{
      const idleSample=evidence;evidence=undefined;
      const frames=frameScope(),win=armDispatch(job,dispatchWithinMs),opts=Object.freeze({signal:job.signal});
      let route='none',attempted=false,result,action,used,surface,binding,visit,receipt,watch,observedVersion;
      const accept=shot=>{if(panels){panels.accept(receipt,shot);acceptedVisit=visit;}};
      let prior,nextPreparation,preparation,lease;
      let speculativeMs=0,layoutOverlapMs=0,pairedReview=false,effectWhilePendingMs=0;
      let watchStartMs,layoutStartMs,speculativeStartMs;
      let captureMs=0,captures=0,watchMs=0,waitMs=0,layoutMs=0;
      async function capture(){
        const start=performance.now();
        captures++;
        try{return await host.capture(opts);}
        finally{captureMs+=performance.now()-start;}
      }
      const planner=plan&&require('./goal-window.cjs').goalWindow(plan,job);
      function guard(){
        win.guard();
        planner?.check();
        if(panels){
          const current=watchVisit();
          need(Number.isSafeInteger(current)&&current>=0,'watch-invalid-visit');
          visit??=current;
          need(visit===current,'watch-visit-changed');
          if(lease)need(readLease(visit)===lease,'return-lease-revoked');
        }
        if(surfaceKey){
          const key=surfaceKey();
          need(typeof key==='string'&&key.trim()===key&&key.length>=1&&key.length<=128&&
            !/[\p{Cc}\p{Cf}]/u.test(key),'invalid-mark-surface');
          surface??=key;
          need(surface===key&&(!pending||pending.surface===surface),'mark-surface-changed');
        }
        need(!marks||!host.cosmetic,'mark-unstable-surface');
        need(!closed&&host.guardedInput===true&&host.reversibleSurface===true&&scope(host)===owner,
          'switch-session-changed');
      }
      async function operation(){
        guard();
        const lead=plan?.visitTicket!==undefined?idleSample:undefined;
        if(plan?.visitTicket!==undefined){
          need(lead&&lead.ticket===plan.visitTicket,'visit-ticket-invalid');
          need(lead.visit===visit,'watch-visit-changed');
        }
        if(preparing){
          if(!active||suspended||acceptedVisit===undefined||visit<=acceptedVisit||prepared)
            return {status:'handoff',reason:'preparation-unavailable'};
        }else{
          prior=prepared;prepared=undefined;
          if(prior){
            need(visit===prior.visit,'preparation-visit-changed');
            need(performance.now()<prior.until,'preparation-expired');
          }
        }
        need(!transferMode||active&&model,'transfer-needs-calibration');
        if(planner){
          // A separate prepare() would put unmeasured work outside this window.
          need(!prior,'goal-already-prepared');
          planner.begin();
          if(!plan.overlap)({text,on}=await planner.receive());
          guard();planner.startScan();
        }
        if(returnLease&&active&&allowLayout&&!transferMode&&!lead&&!prior&&!suspended&&
            !preparing&&acceptedVisit!==undefined&&visit>acceptedVisit){
          lease=readLease(visit);
          if(lease){
            need(!spent.has(lease),'return-lease-reused');
            spent.add(lease);
          }
          guard();
        }
        const source=await capture();
        const acquired=performance.now();
        guard();
        const before=pin(source,frames);
        if(lead)need(lead.version===before.version&&lead.key===frameKey(before.raw),'visit-frame-changed');
        guard();
        let speculative;
        if(panels){
          const watchStart=acquired;watchStartMs=watchStart-job.start;
          observedVersion=before.version;
          if(prior){
            need(prior.version===before.version&&frameKey(before.raw)===prior.key,'preparation-frame-changed');
            const ageMs=performance.now()-prior.at;
            need(performance.now()<prior.until,'preparation-expired');
            watch=Object.freeze({id:prior.receipt.id,mode:'prepared',samples:1});
            receipt=prior.receipt;
            preparation=Object.freeze({ageMs,elapsedMs:prior.elapsedMs,samples:prior.samples});
          }else{
            // Only on a trusted new visit. A speculative read may compute
            // geometry but cannot assign an ID, grant input or invoke a
            // teacher. Keep the host lock until both readers have settled.
            const control=new AbortController();
            const cancel=()=>control.abort();
            let work,started,ended;
            const launch=usingLead=>{
              if(usingLead&&lead?.bind)return;
              if(!plan?.earlyLayout||!active||!allowLayout||suspended||visit<=acceptedVisit)return;
              guard();
              started=performance.now();speculativeStartMs=started-job.start;
              job.signal.addEventListener('abort',cancel,{once:true});
              work=model.preview(before.clean,{signal:control.signal,recognize,
                guard:()=>{control.signal.throwIfAborted();guard();}})
                .then(bind=>({bind}),error=>({error})).finally(()=>{ended=performance.now();});
            };
            try{
              receipt=await panels.route({before,acquired,visit,locked:!!lease,guard,signal:job.signal,resume:suspended,
                lead,onNovel:plan?.earlyLayout&&active&&allowLayout?launch:undefined,waited:ms=>{waitMs+=ms;},
                read:async()=>{const frame=await capture();guard();same(frame,before);},
                diagnose:info=>{watch=Object.freeze(info);}});
              guard();
              const settled=performance.now();
              watchMs=settled-watchStart;
              if(work){
                const outcome=await work;
                guard();
                if('error' in outcome)throw outcome.error;
                speculativeMs=ended-started;
                layoutOverlapMs=Math.max(0,Math.min(ended,settled)-started);
                speculative=outcome.bind('watch-'+receipt.id);
              }
            }finally{
              if(work){
                job.signal.removeEventListener('abort',cancel);
                cancel();await work;
              }
            }
          }
          guard();
          surface='watch-'+receipt.id;
          if(lead?.bind&&watch?.earlierSamples&&watch.mode==='observe'&&active&&plan.earlyLayout&&allowLayout){
            speculative=lead.bind(surface);
            watch=Object.freeze({...watch,earlierLayout:true});
          }
          need(!pending||pending.surface===surface,'mark-surface-changed');
        }
        if(preparing){
          // Read-only boundary: no goal, no permission to act, no teacher.
          const token=await model.prepare(before.clean,{...opts,guard,surface,recognize});
          guard();
          const current=await capture();
          guard();same(source,before);same(current,before);
          const key=frameKey(before.raw),at=performance.now();
          nextPreparation={at,until:at+preparationAge,samples:watch.samples,
            token,receipt,visit,version:before.version,key};
          return {status:'prepared',maxAgeMs:preparationAge};
        }
        let target,inventory,local=false,reached=false,observed,firstPanel,scan;
        if(model){
          const layoutStart=performance.now();layoutStartMs=layoutStart-job.start;
          scan=await model.read(before.clean,{...opts,guard,surface,recognize,prepared:speculative??prior?.token,canTransfer:restoring||active&&allowLayout});
          layoutMs=performance.now()-layoutStart;
          guard();
        }
        if(planner){
          planner.endScan();
          if(plan.overlap)({text,on}=await planner.receive());
          guard();
          if(plan.readLabels)plan.labels=labelList(plan.readLabels());
          guard();
          const fresh=await capture();
          guard();same(source,before);same(fresh,before);
        }
        const intent=Object.freeze({text,on});
        const state=marks||(observing?require('./switch-state.cjs'):null);
        const locate=shot=>state.locate({shot,text,recognize,guard,signal:job.signal,decoration:host.cosmetic});
        const family=keyed?{surface}:undefined;
        const extra=[...(marks?['verifiedMarks']:[]),...(keyed?['sameMarkFamily']:[])];
        function checkMarks(consent){
          need(!marks||consent.verifiedMarks===true,'mark-inventory-not-approved');
          need(!keyed||consent.sameMarkFamily===true,'mark-family-not-approved');
        }
        async function observe(shot,second){
          guard();
          const answer=await permit(Object.freeze({version:shot.version,action:null,inventory,
            intent,operation:'observe',...family}),opts);
          guard();
          const code='state-observation-not-permitted';
          const consent=fields(answer,['allowed','uniformPolarity','allowObservation',...extra],code);
          checkMarks(consent);
          need(consent.allowed===true&&consent.uniformPolarity===true&&consent.allowObservation===true,code);
          const live=await capture();
          guard();same(live,shot);
          const png=Buffer.from(shot.clean);
          const checkpoint=()=>{same(live,shot);guard();};
          checkpoint();
          totals[second?'reviews':'decisions']++;
          const reply=await readState(Object.freeze({png,text}),
            Object.freeze({signal:job.signal,guard:checkpoint}));
          checkpoint();
          need(png.equals(shot.clean),'switch-frame-changed');
          return state.stateOf(reply,text);
        }
        async function recheckSource(){
          guard();
          need(await plan.checkSource(opts)===true,'goal-source-changed');
          guard();
        }
        function checkInventory(rows){
          if(plan?.labels)need(isDeepStrictEqual(plan.labels,rows.map(r=>r.text).sort()),'goal-inventory-mismatch');
        }
        if(scan){
          checkInventory(scan.rows);
          binding=scan.binding;
          used=scan.used;
          target=scan.rows.find(r=>r.text===text);
          need(target,'switch-label-absent');
          inventory=controls(scan.rows);
          need(separate(scan.rows,host.cosmetic),'switch-decoration-overlap');
          if(!forceTeacher)reached=(target.state==='B'?stateB:!stateB)===on;
          local=active&&allowLocal&&!forceTeacher&&!alwaysAsk;
        }
        if(local){
          route='local';
          action=reached?null:center(target);
        }else if(observing){
          route='agent';
          // Reuse a layout only under an exact frame or through the
          // learned decoder that checks every out-of-pattern pixel.
          if(marks&&model)firstPanel={rows:inventory,target};
          else if(marks&&pending?.text===text&&pending.end.equals(before.clean))firstPanel=pending.panel;
          else if(marks&&learnFromPeers&&pending&&pending.end.equals(before.clean)&&
              require('./pixel-labels.cjs').isPixelLabels(recognize)){
            // The entire post-review image matches. Reuse only its immutable
            // geometry. The new target still needs a fresh grant and two reads.
            const rows=pending.panel.rows,peer=rows.find(row=>row.text===text);
            need(peer,'switch-label-absent');
            firstPanel=Object.freeze({rows,target:peer});
          }else firstPanel=await locate(before);
          guard();
          checkInventory(firstPanel.rows);
          const fresh=controls(firstPanel.rows);
          need(!inventory||isDeepStrictEqual(inventory,fresh),'switch-panel-changed');
          inventory=fresh;
          observed=await observe(before,false);
          guard();
          if(marks&&firstPanel===pending?.panel)need(observed===pending.on,'switch-shadow-disagreement');
          if(target&&!forceTeacher)need(reached===(observed===on),'switch-shadow-disagreement');
          action=observed===on?null:center(firstPanel.target);
        }else{
          route='agent';
          const png=Buffer.from(before.clean);
          guard();
          totals.decisions++;
          const reply=await decide(Object.freeze({png,...intent}),opts);
          guard();need(png.equals(before.clean),'switch-frame-changed');
          action=point(reply,before);
          if(target)need(!reached&&inside(action,target),'switch-shadow-disagreement');
        }
        same(source,before);
        // An authorization is current for one request and one complete
        // panel. It cannot supply a location, a correct answer or a state.
        const authorize=async()=>{
          guard();
          const answer=await permit(Object.freeze({version:before.version,action,inventory,intent,...family}),opts);
          guard();same(source,before);
          const consent=fields(answer,['allowed','uniformPolarity',...extra],'switch-not-permitted');
          checkMarks(consent);
          need(consent.allowed===true,'switch-not-permitted');
          need(consent.uniformPolarity===true,'switch-polarity-unknown');
        };
        await authorize();
        const live=await capture();
        guard();same(live,before);
        await authorize();
        same(live,before);
        if(!action){
          if(!local){
            need(observing&&await observe(before,true)===on,'switch-review-failed');
            guard();
          }
          // No input. Require a stable independent read AFTER the last grant.
          if(plan?.checkSource)await recheckSource();
          const checked=await capture();
          guard();same(checked,before);
          accept(before);
          return {status:'already'};
        }
        if(plan?.checkSource)await recheckSource();
        attempted=true;
        const response=await win.dispatch(commit=>host.act(live,action,{signal:job.signal,commit}),
          ()=>{same(live,before);same(source,before);guard();});
        guard();
        // Once the input has returned, an independent source may start
        // its last read while we decode and verify the destination. The
        // final destination capture remains AFTER both have succeeded.
        function verifyEffect(){
          const after=pin(response,frames);
          need(before.version!==after.version&&before.width===after.width&&before.height===after.height&&
            !before.clean.equals(after.clean),'switch-no-effect');
          if(target)need(model.verify(before.clean,after.clean,target),'switch-wrong-effect');
          return after;
        }
        let after;
        if(local&&plan?.parallelReview){
          pairedReview=true;
          const check=recheckSource();
          const start=performance.now();
          let invalidEffect;
          try{after=verifyEffect();}catch(e){invalidEffect=e;}
          effectWhilePendingMs=performance.now()-start;
          // Keep the lease and report a wrong effect even on a dual fault.
          const [outcome]=await Promise.allSettled([check]);
          guard();
          if(invalidEffect)throw invalidEffect;
          if(outcome.status==='rejected')throw outcome.reason;
        }else after=verifyEffect();
        if(!local&&observing){
          // The marked reader checks the entire frame outside the target,
          // including every label. Never let a new OCR box move the target.
          if(marks)state.singleChange(before,after,firstPanel);
          else{
            const next=await locate(after);
            guard();
            state.singleChange(before,after,firstPanel,next);
          }
          need(observed===!on&&await observe(after,true)===on,'switch-review-failed');
        }else if(!local){
          const first=Buffer.from(before.clean),last=Buffer.from(after.clean);
          guard();
          totals.reviews++;
          const reply=await review(Object.freeze({before:first,after:last,action,...intent}),opts);
          guard();
          const verdict=fields(reply,['text','from','to','onlyTarget'],'invalid-switch-review');
          need(first.equals(before.clean)&&last.equals(after.clean)&&verdict.onlyTarget===true&&
            verdict.text===text&&verdict.from===!on&&verdict.to===on,'switch-review-failed');
        }
        guard();
        if(plan?.checkSource&&!pairedReview)await recheckSource();
        const confirm=await capture();
        guard();same(response,after);same(confirm,after);
        if(!local&&!transferMode&&!(active&&alwaysAsk)){
          if(model){
            if(restoring){
              // This path follows an actual, teacher-reviewed transition
              // on a fresh authorized layout. A no-op returns earlier.
              restoring=false;totals.shadows++;active=true;
            }else if(model.origin&&text!==model.origin.text&&apart(target,model.origin)&&
                (!model.partner||text!==model.partner.text&&apart(target,model.partner))){
              totals.shadows++;active=true;
            }
          }else if(pending&&pending.end.equals(before.clean)&&(
            pending.text===text&&pending.on!==on&&pending.start.equals(after.clean)||
            learnFromPeers&&pending.text!==text)){
            const secondRow=pending.text===text?undefined:{text,forward:pending.on===on};
            const learn=marks?marks.learnSwitchMap:learnSwitchMap;
            const learned=await learn({before:pending.start,changed:pending.end,
              panel:pending.panel,reverse:firstPanel,surface,edgeTolerance,secondRow,
              restored:after.clean,recognize,signal:job.signal,guard});
            guard();
            const witness=secondRow?learned.partner:learned.origin;
            need(witness?.text===text&&inside(action,witness)&&learned.origin.text===pending.text&&
              inside(pending.action,learned.origin)&&
              separate(learned.initial.rows,host.cosmetic),'switch-not-grounded');
            const final=await capture();
            guard();same(final,after);
            model=learned;stateB=pending.on;
            pending.start.fill(0);pending.end.fill(0);pending=undefined;
          }else{
            clear();
            pending={start:before.clean,end:after.clean,action,text,on,panel:marks?firstPanel:undefined,surface};
          }
        }
        accept(after);
        return {status:'changed'};
      }
      try{
        if(blocked)result={status:'inspect',reason:'needs-reset'};
        else{
          result=await job.io(operation);
          if(preparing){
            if(nextPreparation)prepared=nextPreparation;
          }else{suspended=undefined;totals.accepted++;}
          if(route==='local')totals[result.status==='changed'?'localChanges':'localSkips']++;
        }
      }catch(e){
        // No automated retry. A dispatched or outstanding operation stays
        // quarantined until the owner inspects and explicitly resets it.
        blocked=attempted||job.pending();
        const reason=job.reason(e);
        // A single, pre-input, same-visit visual veto can be revisited on a
        // fresh owner request. Never replay a suppressed request. Never
        // retain anything across a failed grant, timeout or pending effect.
        if(panels&&active&&!suspended&&!blocked&&watch?.mode==='conflict'&&
            (reason==='watch-detail-change'||reason==='watch-unverified-frame')){
          suspended={version:observedVersion};
        }else{clear();panels?.clear();}
        result={status:blocked?'inspect':'handoff',reason};
      }
      const timing=planner&&Object.freeze({...planner.close(),captureMs,captures,watchMs,waitMs,layoutMs,
        speculativeMs,layoutOverlapMs,pairedReview,effectWhilePendingMs,watchStartMs,layoutStartMs,speculativeStartMs});
      const raster=frames.close(),dispatch=win.close(),elapsedMs=performance.now()-job.start;
      if(nextPreparation&&prepared===nextPreparation)prepared.elapsedMs=elapsedMs;
      return Object.freeze({...result,route,stage:stage(),used,raster,...(timing?{timing}:{}),...(preparation?{preparation}:{}),...(watch?{watch}:{}),...(binding?{binding}:{}),attempted,dispatch,
        dispatched:dispatch.committedMs!==null,pendingHost:job.pending(),elapsedMs});
    });
  }
  return Object.freeze({run,observeVisit,prepare,runPlanned,saveAndClose,close,forget,counts:()=>Object.freeze({...totals,stage:stage(),reader:model?.stats()})});
}
function createHarnessSwitchPilot(options){
  const {host,recognize,permit,allowScreenshots,pairedMarks,surfaceKey,watchVisit,returnLease,edgeTolerance,learnFromPeers,memory,alwaysAsk}=fields(options,
    ['host','recognize','permit','allowScreenshots','pairedMarks','surfaceKey','watchVisit','returnLease','edgeTolerance','learnFromPeers','memory','alwaysAsk'],'invalid-switch-pilot');
  const {createSwitchReader}=require('./sdk.cjs');
  return createSwitchPilot({host,recognize,permit,pairedMarks,surfaceKey,watchVisit,returnLease,edgeTolerance,learnFromPeers,memory,alwaysAsk,readState:createSwitchReader({allowScreenshots})});
}
module.exports={createSwitchPilot,createHarnessSwitchPilot};
