'use strict';
// The upstream agent supplies an explicit desired state. The observer never
// toggles for exploration. Only two naturally occurring, reviewed inverse
// transitions and a separate reviewed transfer can enable a local action.
const {isProxy}=require('node:util/types');
const {performance}=require('node:perf_hooks');
const {createGate,scope,armDispatch,rgbPlane,encodePlane}=require('./sdk.cjs');
const {learnSwitchMap,textKey}=require('./switch-map.cjs');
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
function pin(view){
  const {png,version}=fields(view,['png','version'],'invalid-switch-capture');
  need(!isProxy(png)&&Buffer.isBuffer(png)&&!(png.buffer instanceof SharedArrayBuffer)&&
    png.length>=45&&png.length<=8388608&&
    ((typeof version==='string'&&version.trim().length>0&&version.length<=512)||
     (Number.isSafeInteger(version)&&version>=1)),'invalid-switch-capture');
  const raw=Buffer.from(png),image=rgbPlane(raw);
  need(image.width*image.height<=4194304,'invalid-switch-capture');
  const clean=encodePlane(image).png;
  need(clean.length<=8388608,'invalid-switch-capture');
  return {raw,clean,version,width:image.width,height:image.height};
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
  const {host,decide,review,recognize,permit}=fields(options,
    ['host','decide','review','recognize','permit'],'invalid-switch-pilot');
  need(host?.reversibleSurface===true&&host.guardedInput===true&&typeof host.sessionKey==='string'&&
    host.sessionKey.length>0&&[host.capture,host.act,decide,review,recognize,permit].every(
      f=>!isProxy(f)&&typeof f==='function'),'invalid-switch-pilot');
  const gate=createGate(),owner=scope(host);
  let pending,model,stateB,active=false,blocked=false,closed=false;
  const totals={decisions:0,reviews:0,accepted:0,localChanges:0,localSkips:0,shadows:0};
  function clear(){
    if(pending){pending.start.fill(0);pending.end.fill(0);}
    model?.close();
    pending=model=stateB=undefined;active=false;
  }
  const stage=()=>closed?'closed':blocked?'inspect':active?'active':model?'shadow':pending?'observed':'cold';
  function forget(){gate.idle();clear();blocked=false;}
  function close(){forget();closed=true;}
  function run(request){
    const {text,on,allowLocal=false,timeoutMs=30000,dispatchWithinMs=timeoutMs,signal}=fields(
      request,['text','on','allowLocal','signal','timeoutMs','dispatchWithinMs']);
    textKey(text);
    need(!closed&&typeof on==='boolean'&&typeof allowLocal==='boolean'&&
      Number.isSafeInteger(timeoutMs)&&timeoutMs>=1&&timeoutMs<=1800000&&
      Number.isSafeInteger(dispatchWithinMs)&&dispatchWithinMs>=1&&dispatchWithinMs<=timeoutMs);
    return gate.exclusive(host,{timeoutMs,signal},async job=>{
      const win=armDispatch(job,dispatchWithinMs),opts=Object.freeze({signal:job.signal});
      let route='none',attempted=false,result,action,used;
      function guard(){
        win.guard();
        need(!closed&&host.guardedInput===true&&host.reversibleSurface===true&&scope(host)===owner,
          'switch-session-changed');
      }
      async function operation(){
        guard();
        const source=await host.capture(opts);
        guard();
        const before=pin(source),intent=Object.freeze({text,on});
        guard();
        let target,inventory,local=false,reached=false;
        if(model){
          const scan=await model.read(before.clean,{...opts,guard});
          guard();
          used=scan.used;
          target=scan.rows.find(r=>r.text===text);
          need(target,'switch-label-absent');
          inventory=controls(scan.rows);
          need(separate(scan.rows,host.cosmetic),'switch-decoration-overlap');
          reached=(target.state==='B'?stateB:!stateB)===on;
          local=active&&allowLocal;
        }
        if(local){
          route='local';
          action=reached?null:center(target);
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
          const answer=await permit(Object.freeze({version:before.version,action,inventory,intent}),opts);
          guard();same(source,before);
          const consent=fields(answer,['allowed','uniformPolarity'],'switch-not-permitted');
          need(consent.allowed===true,'switch-not-permitted');
          need(consent.uniformPolarity===true,'switch-polarity-unknown');
        };
        await authorize();
        const live=await host.capture(opts);
        guard();same(live,before);
        await authorize();
        same(live,before);
        if(!action){
          // No input. Require a stable independent read AFTER the last grant.
          const checked=await host.capture(opts);
          guard();same(checked,before);
          return {status:'already'};
        }
        attempted=true;
        const response=await win.dispatch(commit=>host.act(live,action,{signal:job.signal,commit}),
          ()=>{same(live,before);same(source,before);guard();});
        guard();
        const after=pin(response);
        need(before.version!==after.version&&before.width===after.width&&before.height===after.height&&
          !before.clean.equals(after.clean),'switch-no-effect');
        if(target)need(model.verify(before.clean,after.clean,target),'switch-wrong-effect');
        if(!local){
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
        const confirm=await host.capture(opts);
        guard();same(response,after);same(confirm,after);
        if(!local){
          if(model){
            if(text!==model.origin.text&&apart(target,model.origin)){
              totals.shadows++;active=true;
            }
          }else if(pending&&pending.text===text&&pending.on!==on&&pending.end.equals(before.clean)&&
            pending.start.equals(after.clean)){
            const learned=await learnSwitchMap({before:pending.start,changed:pending.end,
              restored:after.clean,recognize,signal:job.signal,guard});
            guard();
            need(learned.origin.text===text&&inside(action,learned.origin)&&inside(pending.action,learned.origin)&&
              separate(learned.initial.rows,host.cosmetic),'switch-not-grounded');
            const final=await host.capture(opts);
            guard();same(final,after);
            model=learned;stateB=pending.on;
            pending.start.fill(0);pending.end.fill(0);pending=undefined;
          }else{
            clear();
            pending={start:before.clean,end:after.clean,action,text,on};
          }
        }
        return {status:'changed'};
      }
      try{
        if(blocked)result={status:'inspect',reason:'needs-reset'};
        else{
          result=await job.io(operation);
          totals.accepted++;
          if(route==='local')totals[result.status==='changed'?'localChanges':'localSkips']++;
        }
      }catch(e){
        // No automated retry. A dispatched or outstanding operation stays
        // quarantined until the owner inspects and explicitly resets it.
        blocked=attempted||job.pending();
        clear();
        result={status:blocked?'inspect':'handoff',reason:job.reason(e)};
      }
      const dispatch=win.close();
      return Object.freeze({...result,route,stage:stage(),used,attempted,dispatch,
        dispatched:dispatch.committedMs!==null,pendingHost:job.pending(),elapsedMs:performance.now()-job.start});
    });
  }
  return Object.freeze({run,close,forget,counts:()=>Object.freeze({...totals,stage:stage(),reader:model?.stats()})});
}
module.exports={createSwitchPilot};
