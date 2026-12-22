'use strict';
// attachSwitchPanel is opt-in for a caller-owned, isolated Playwright preview. No page injection,
// listeners, model, persistent state, automatic navigation or retry. The app
// must guarantee exclusive, quiescent input including the final dispatch gap.
const {createHash}=require('node:crypto');
const {isPromise}=require('node:util/types');
const {createPixelPage}=require('../sdk.cjs');
const {createWebMarkLabels}=require('../web-mark-labels.cjs');
const {createSwitchPilot}=require('../switch-pilot.cjs');
const {textKey}=require('../switch-map.cjs');
const need=ok=>{if(!ok)throw Object.assign(Error('panel-unavailable'),{code:'panel-unavailable'});};
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const key=s=>textKey(s).toLowerCase();

// Runs in a trusted test application. Never ask for checked, selected,
// classes, model output or application data. Element identity is tracked in
// a WeakMap scoped to this handle, including identical-looking replacements.
function makeInspector({id,kind}){
  const ids=new WeakMap();
  let next=0;
  function identity(el){
    if(!ids.has(el))ids.set(el,++next);
    return ids.get(el);
  }
  function check(ok){if(!ok)throw Error('unavailable');}
  function visible(el){
    check(el.isConnected&&el.getClientRects().length===1&&
      !el.closest('form,a,dialog,[popover],[hidden],:disabled,[disabled],[inert],[contenteditable],'+
        '[aria-disabled=true i],[aria-hidden=true i],[aria-readonly=true i]'));
    for(let n=el;n;n=n.parentElement){
      const s=getComputedStyle(n);
      check(!n.shadowRoot&&s.pointerEvents!=='none'&&s.opacity==='1'&&s.visibility==='visible'&&
        s.transform==='none'&&s.scale==='none'&&s.translate==='none'&&s.rotate==='none'&&
        s.clipPath==='none'&&s.maskImage==='none'&&s.filter==='none'&&s.zoom==='1');
    }
    const {x,y,width,height}=el.getBoundingClientRect();
    check(x>=0&&y>=0&&x+width<=innerWidth&&y+height<=innerHeight&&width>=4&&height>=4);
    for(const f of [.2,.5,.8]){
      const hit=document.elementFromPoint(x+width*f,y+height/2);
      check(hit===el||el.contains(hit));
    }
    return {x,y,width,height};
  }
  const unique=id=>{
    const nodes=document.querySelectorAll('#'+CSS.escape(id));
    check(nodes.length===1);
    return nodes[0];
  };
  return ()=>{
    check(document.visibilityState==='visible'&&document.hasFocus()&&window.top===window&&!frames.length&&
      devicePixelRatio===1&&visualViewport.scale===1&&!document.getAnimations().length&&
      document.fonts.status==='loaded'&&!document.pointerLockElement&&!document.fullscreenElement&&
      !document.querySelector('dialog[open],[aria-modal=true i],:popover-open'));
    const root=unique(id);
    const controls=[...root.querySelectorAll('input,button,textarea,select,a,[role=switch],[role=checkbox]')];
    check(controls.length>=2&&controls.length<=16);
    const rows=controls.map(control=>{
      let label;
      if(kind==='checkbox'){
        check(control.matches('input[type=checkbox]')&&!control.indeterminate&&!control.readOnly&&
          !control.form&&control.labels.length===1);
        label=control.labels[0];
      }else{
        const name=control.getAttribute('aria-labelledby');
        check(control.matches('button[type=button]')&&!control.form&&
          !control.matches('[popovertarget],[commandfor],[aria-haspopup],[aria-expanded]')&&
          name&&!/\s/u.test(name));
        label=unique(name);
        check(label.matches('span,b,strong,div'));
      }
      check(root.contains(label)&&!label.contains(control)&&!control.contains(label)&&
        !control.hasAttribute('aria-label')&&!label.matches('[aria-label],[aria-labelledby]')&&
        !(kind==='checkbox'&&control.hasAttribute('aria-labelledby'))&&label.childElementCount===0&&
        getComputedStyle(label).textTransform==='none'&&label.innerText===label.textContent&&
        label.innerText===label.innerText.trim()&&label.innerText);
      const rect=visible(control),l=visible(label);
      check([rect.x,rect.y,rect.width,rect.height].every(Number.isSafeInteger)&&
        rect.width>=8&&rect.height>=8&&rect.width%2===0&&rect.height%2===0&&
        document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)===control);
      return {text:label.innerText,...rect,identity:[identity(control),identity(label)],
        label:{x:Math.ceil(l.x),y:Math.ceil(l.y),width:Math.floor(l.width),height:Math.floor(l.height)}};
    });
    rows.sort((a,b)=>a.y-b.y||a.x-b.x);
    return {root:identity(root),rows,width:innerWidth,height:innerHeight};
  };
}

async function attachSwitchPanel({page,rootId,kind='checkbox',scope,readState,pixelOCR,memory,returnLease,
  exclusiveReversible=false,sameMarkFamily=false,edgeTolerance=false,learnFromPeers=false}={}){
  need(exclusiveReversible===true&&sameMarkFamily===true&&['checkbox','painted'].includes(kind)&&
    typeof scope==='function'&&typeof readState==='function'&&typeof rootId==='string'&&
    /^[a-zA-Z][\w-]{0,95}$/u.test(rootId));
  need(pixelOCR===undefined||typeof pixelOCR==='function');
  // Trusted host signal. There is no inferred authorization from the DOM.
  let closed=false,busy=false,quarantined=false,lastVisit=-1,layout=null;
  let seenVisit=-1,seenRevision=-1,pending=false;
  function owner(){
    const grant=scope();
    if(isPromise(grant)){grant.catch(()=>{});need(false);}
    need(grant&&typeof grant==='object');
    const {epoch,visit,revision,labels}=grant;
    need(!closed&&typeof epoch==='string'&&epoch.length>0&&epoch.length<=128&&epoch.trim()===epoch&&
      Number.isSafeInteger(visit)&&visit>=0&&visit>=seenVisit&&Number.isSafeInteger(revision)&&revision>=0&&
      (visit!==seenVisit||revision>=seenRevision)&&
      Array.isArray(labels)&&labels.length>=2&&labels.length<=16&&new Set(labels.map(key)).size===labels.length);
    seenVisit=visit;seenRevision=revision;
    return {epoch,visit,revision,labels:labels.slice().sort()};
  }
  const original=owner();
  const authority=()=>{const o=owner();need(o.epoch===original.epoch);return o.epoch;};
  const inspector=await page.evaluateHandle(makeInspector,{id:rootId,kind});
  let host,pilot;
  async function inventory(signal){
    signal?.throwIfAborted();
    const a=owner();
    const frame=await inspector.evaluate(fn=>fn());
    signal?.throwIfAborted();
    const b=owner();
    const names=frame.rows.map(r=>r.text).sort();
    need(a.epoch===original.epoch&&hash(a)===hash(b)&&hash(a.labels)===hash(names));
    const fingerprint=hash(frame);
    if(a.visit===lastVisit)need(fingerprint===layout);
    lastVisit=a.visit;layout=fingerprint;
    return {frame,token:hash([a,fingerprint])};
  }
  try{
    await inventory();
    host=createPixelPage({page,context:'authorized-switch-panel',reversibleSurface:true,authority,
      authorize:async({signal})=>(await inventory(signal)).token});
    // Optional screenshot path has no fallback to the host's label data.
    // The DOM inventory remains on the authorization side in both modes.
    const recognize=pixelOCR!==undefined?require('../pixel-labels.cjs').createPixelLabels({recognize:pixelOCR}):
      kind==='checkbox'?createWebMarkLabels({page,selector:'#'+rootId+' label'}):
      async(_png,{signal})=>{
        const {frame:{width,height,rows}}=await inventory(signal);
        return {width,height,lines:rows.map(({label,text})=>({...label,text,confidence:1}))};
      };
    async function permit({inventory:proposal,action,intent,operation},{signal}){
      const {frame:{rows}}=await inventory(signal);
      const target=rows.find(r=>r.text===intent.text);
      const verified=!!target&&proposal?.length===rows.length&&rows.every((r,i)=>
        ['x','y','width','height','text'].every(k=>r[k]===proposal[i][k]));
      const allowed=verified&&(!action||(action.op==='click'&&action.x===target.x+target.width/2&&
        action.y===target.y+target.height/2));
      return {allowed,verifiedMarks:verified,sameMarkFamily:true,uniformPolarity:true,
        ...(operation?{allowObservation:allowed&&operation==='observe'}:{})};
    }
    pilot=createSwitchPilot({host,recognize,permit,pairedMarks:true,watchVisit:()=>owner().visit,returnLease,
      readState,edgeTolerance,learnFromPeers,memory});
  }catch(e){host?.close();await inspector.dispose().catch(()=>{});throw e;}
  async function invoke(method,request){
    need(!closed&&!busy&&!quarantined);
    busy=true;
    try{
      const out=await pilot[method](request);
      pending=out.pendingHost;
      if(out.status==='inspect'||pending)quarantined=true;
      return out;
    }finally{busy=false;}
  }
  async function close(){
    if(closed)return;
    need(!busy);closed=true;
    host.close();
    // A pending operation can still hold the core lock. Closing the host
    // revokes the input surface immediately. The abandoned pilot cannot run.
    try{pilot.close();}catch(e){if(!pending||e.code!=='already-running')throw e;}
    finally{await inspector.dispose().catch(()=>{});}
  }
  async function saveAndClose(){
    need(!closed&&!busy&&!quarantined&&memory!==undefined);
    try{return pilot.saveAndClose();}finally{await close();}
  }
  const run=request=>invoke('run',request),prepare=options=>invoke('prepare',options);
  const observeVisit=options=>invoke('observeVisit',options);
  const runPlanned=options=>invoke('runPlanned',options);
  return Object.freeze({run,observeVisit,prepare,runPlanned,saveAndClose,close,counts:pilot.counts});
}
// Separate DOM draft adapter. Its checks and input contract differ.
const {attachDraftTable,inspectDraftTable}=require('./draft-table.cjs');
const {createDraftMemory,openDraftMemory}=require('./draft-memory.cjs');
const {eraseStoredDraftMemory}=require('./draft-store.cjs');
module.exports={attachSwitchPanel,attachDraftTable,inspectDraftTable,createDraftMemory,openDraftMemory,eraseStoredDraftMemory};
