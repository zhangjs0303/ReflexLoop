'use strict';
// Native semantic path for trusted, reversible HTML drafts. All page
// comparisons and activation share one renderer turn. No pixel action,
// form submission, retry, persisted examples or background model.
const {isProxy}=require('node:util/types');
const {performance}=require('node:perf_hooks');
const {createRowHabit,describeRowSchema}=require('../row-habit.cjs');
const {textKey}=require('../switch-map.cjs');
const {visualChoice}=require('./draft-visual.cjs');
const {acquire}=require('./draft-memory.cjs');
const held=new WeakSet();
const need=(v,code='invalid-draft')=>{if(!v)throw Object.assign(Error(code),{code});};

// Serialized by Playwright. The JSHandle belongs to the original document.
// No remote string is compiled. Only visible columns go to the planner.
function install({tableId,labelColumn,checkColumn,visual,discover}){
  let active;
  const check=(ok,reason='draft-unavailable')=>{if(!ok)throw Error(reason);};
  function visible(el){
    check(el.isConnected&&el.getClientRects().length===1&&
      !el.closest('form,dialog,[popover],[hidden],[inert],:disabled,[contenteditable],a,button,'+
        '[aria-hidden=true i],[aria-disabled=true i],[aria-readonly=true i]'));
    for(let n=el;n;n=n.parentElement){
      const s=getComputedStyle(n);
      check(!n.shadowRoot&&s.visibility==='visible'&&s.opacity==='1'&&s.pointerEvents!=='none'&&
        s.clipPath==='none'&&s.filter==='none'&&s.transform==='none'&&s.maskImage==='none');
    }
    const {x,y,width,height}=el.getBoundingClientRect();
    check(width>=4&&height>=4&&x>=0&&y>=0&&x+width<=innerWidth&&y+height<=innerHeight);
    for(const f of [.2,.5,.8]){
      const hit=document.elementFromPoint(x+width*f,y+height/2);
      check(hit&&(hit===el||el.contains(hit)));
    }
    return [x,y,width,height];
  }
  function text(el){
    const style=getComputedStyle(el);
    check(parseFloat(style.fontSize)>=8&&style.textTransform==='none'&&
      !el.childElementCount&&el.textContent===el.innerText&&el.innerText.trim()===el.innerText&&
      el.innerText&&el.innerText.length<=256&&el.scrollWidth<=el.clientWidth+1&&el.scrollHeight<=el.clientHeight+1&&
      !el.matches('[aria-label],[aria-labelledby]')&&
      ['::before','::after'].every(p=>['none','normal'].includes(getComputedStyle(el,p).content)));
    return el.innerText;
  }
  // A table can be transparent. Reject overlapping neighbours even
  // when they ignore pointer events, and image paint behind the crop.
  // This check supplements owner authorization of the entire preview.
  function checkCrop(table,rect){
    const outside=b=>!b.width||!b.height||b.right<=rect.left||b.bottom<=rect.top||
      b.left>=rect.right||b.top>=rect.bottom;
    function paint(el){
      const s=getComputedStyle(el);
      check(s.backgroundImage==='none'&&s.boxShadow==='none'&&s.backdropFilter==='none'&&
        ['::before','::after'].every(p=>['none','normal'].includes(getComputedStyle(el,p).content)),
        'draft-image-overlap');
    }
    let budget=4096;
    function independent(root,skip){
      for(const n of root.childNodes){
        if(n===skip)continue;
        check(--budget>=0,'draft-image-overlap');
        if(n.nodeType===Node.TEXT_NODE&&n.textContent.trim()){
          const r=document.createRange();r.selectNodeContents(n);
          check(Array.from(r.getClientRects()).every(outside),'draft-image-overlap');
        }else if(n.nodeType===Node.ELEMENT_NODE){
          check(Array.from(n.getClientRects()).every(outside)&&!n.shadowRoot,'draft-image-overlap');
          independent(n);
        }
      }
    }
    for(let el=table;el;el=el.parentElement){
      paint(el);
      if(el.parentElement)independent(el.parentElement,el);
    }
    for(const el of table.querySelectorAll('*'))paint(el);
  }
  // The owner provides the exact caption. Never prefer the first,
  // largest or most similar table, even if a duplicate is hidden.
  function locate(instruction){
    if(!discover){
      const nodes=document.querySelectorAll('#'+CSS.escape(tableId));
      check(nodes.length===1);
      return nodes[0];
    }
    const matches=Array.from(document.querySelectorAll('table > caption')).filter(c=>
      c.textContent.trim()===instruction||c.innerText.trim()===instruction);
    check(matches.length===1,'draft-table-ambiguous');
    const table=matches[0].parentElement;
    check(table.querySelectorAll(':scope > caption').length===1&&
      table.querySelectorAll(':scope > thead').length===1&&
      !table.matches('[aria-label],[aria-labelledby],[role]'),'draft-table-ambiguous');
    return table;
  }
  function infer(body,headers){
    const rows=Array.from(body.rows),explicit=new Set(),picks=new Set();
    const code='draft-columns-ambiguous';
    let named=0;
    for(const row of rows){
      check(row.cells.length===headers.length,code);
      const cells=Array.from(row.cells);
      let marked=false;
      const controls=row.querySelectorAll('input,button,textarea,select,[role=checkbox],[role=switch]');
      const box=controls[0];
      check(controls.length===1&&box instanceof HTMLInputElement&&box.type==='checkbox',code);
      const pick=cells.indexOf(box.parentElement);
      check(pick>=0,code);picks.add(pick);
      for(const [i,c] of cells.entries()){
        if(c.tagName==='TH'){
          check(c.scope==='row'&&i!==pick,code);
          explicit.add(i);marked=true;
        }
      }
      const ref=box.getAttribute('aria-labelledby'),label=box.getAttribute('aria-label');
      if(ref!==null||label!==null){
        check(ref===null||label===null,code);
        const matches=cells.filter((c,i)=>i!==pick&&(ref!==null?ref&&c.id===ref:c.textContent===label));
        check(matches.length===1,code);explicit.add(cells.indexOf(matches[0]));marked=true;
      }
      if(marked)named++;
    }
    check(picks.size===1&&explicit.size<=1,code);
    const [pick]=picks;
    let [label]=explicit;
    if(named!==rows.length){
      // Numbers, ISO dates and flags are possible data. A numeric name
      // requires positive semantic evidence, never an ordinal guess.
      const names=headers.map((_,i)=>i).filter(i=>i!==pick&&rows.every(row=>{
        const v=row.cells[i].textContent.normalize('NFKC');
        return /\p{L}/u.test(v)&&!/^(?:true|false)$/i.test(v);
      }));
      check(names.length===1&&(label===undefined||names[0]===label),code);
      [label]=names;
    }
    check(label!==pick,code);
    return {label,pick};
  }
  function snapshot(instruction){
    check(window.top===window&&!frames.length&&document.hasFocus()&&document.visibilityState==='visible'&&
      document.fonts.status==='loaded'&&!document.getAnimations().length&&!document.pointerLockElement&&
      !document.querySelector('dialog[open],[aria-modal=true i],:popover-open'));
    const table=locate(instruction);
    check(table instanceof HTMLTableElement&&table.caption&&table.tHead?.rows.length===1&&
      table.tBodies.length===1&&!table.tFoot&&table.rows.length>=3&&table.rows.length<=17);
    const rects=[visible(table.caption)];
    check(text(table.caption)===instruction,'draft-instruction-changed');
    const head=table.tHead.rows[0];
    check(head.cells.length>=3&&head.cells.length<=10);
    const headers=Array.from(head.cells,c=>{
      check(c.tagName==='TH'&&c.colSpan===1&&c.rowSpan===1);rects.push(visible(c));return text(c);
    });
    const body=table.tBodies[0];
    check(body.rows.length===table.rows.length-1);
    const {label,pick}=discover?infer(body,headers):
      {label:headers.indexOf(labelColumn),pick:headers.indexOf(checkColumn)};
    check(label!==-1&&pick!==-1&&new Set(headers.map(s=>s.normalize('NFKC').toLowerCase())).size===headers.length);
    const mapping={labelColumn:headers[label],checkColumn:headers[pick]};
    const controls=[],rows=[],states=[];
    for(const row of body.rows){
      check(row.cells.length===headers.length);
      const data=Array.from(row.cells,(c,i)=>{
        check(c.colSpan===1&&c.rowSpan===1);rects.push(visible(c));
        if(i!==pick)return text(c);
        const box=c.firstElementChild;
        check(c.childElementCount===1&&!c.textContent.trim()&&box instanceof HTMLInputElement&&
          box.type==='checkbox'&&!box.form&&!box.disabled&&!box.readOnly&&!box.indeterminate&&
          !box.matches('[role],[aria-checked],[popovertarget],[form]')&&
          !box.labels.length);
        rects.push(visible(box));controls.push(box);states.push(box.checked);
        return null;
      });
      const box=controls.at(-1),nameCell=row.cells[label];
      const ref=box.getAttribute('aria-labelledby'),name=box.getAttribute('aria-label');
      if(name!==null)check(ref===null&&name===data[label]);
      if(ref!==null)check(ref&&ref===nameCell.id&&!/\s/u.test(ref)&&
        document.querySelectorAll('#'+CSS.escape(ref)).length===1);
      rows.push({text:data[label],values:Object.fromEntries(headers.flatMap((key,i)=>
        i===label||i===pick?[]:[[key,data[i]]]))});
    }
    let area;
    if(visual){
      const r=table.getBoundingClientRect();
      checkCrop(table,r);
      const x=Math.ceil(r.left),y=Math.ceil(r.top),w=Math.floor(r.right)-x,h=Math.floor(r.bottom)-y;
      check(x>=0&&y>=0&&w>0&&h>0&&x+w<=innerWidth&&y+h<=innerHeight&&w*h<=4194304&&
        visualViewport.scale===1&&visualViewport.offsetLeft===0&&visualViewport.offsetTop===0);
      const boxes=controls.map(el=>{
        const b=el.getBoundingClientRect();
        check(b.left>=x&&b.top>=y&&b.right<=x+w&&b.bottom<=y+h);
        return [b.x-x,b.y-y,b.width,b.height];
      });
      area={x,y,w,h,vw:innerWidth,vh:innerHeight,boxes};
    }
    return {table,controls,states,rows,area,mapping,shape:JSON.stringify([instruction,location.href,headers,mapping,rows,rects,area])};
  }
  const events=['input','change','click','pointerdown','keydown','focusin','blur','scroll','pagehide','resize'];
  function stop(){
    if(!active)return;
    active.observer.disconnect();
    for(const name of events)window.removeEventListener(name,active.listen,true);
    active=null;
  }
  function fresh(x){
    const b=snapshot(x.instruction);
    check(!x.dirty&&!x.observer.takeRecords().length&&b.table===x.before.table&&b.shape===x.before.shape&&
      b.controls.every((el,i)=>el===x.before.controls[i]&&b.states[i]===x.expected[i]),'draft-changed');
  }
  return (cmd)=>{
    let clicked=false;
    try{
      if(cmd.op==='stop'){stop();return {ok:true};}
      if(cmd.op==='inspect'){
        check(!active);
        const {rows,mapping}=snapshot(cmd.instruction);
        return {ok:true,rows,mapping};
      }
      if(cmd.op==='begin'){
        check(!active);
        const at=performance.now(),before=snapshot(cmd.instruction);
        const x=active={at,before,instruction:cmd.instruction,dirty:false,expected:before.states.slice(),seen:[]};
        x.observer=new MutationObserver(()=>{x.dirty=true;});
        x.observer.observe(document,{childList:true,attributes:true,characterData:true,subtree:true});
        x.listen=e=>{
          if(x.target&&e.target===x.target&&e.type===['click','input','change'][x.seen.length])x.seen.push(e.type);
          else x.dirty=true;
        };
        for(const name of events)window.addEventListener(name,x.listen,true);
        return {ok:true,rows:before.rows,area:before.area,mapping:before.mapping,href:location.href};
      }
      const x=active;
      check(x);
      if(cmd.op==='checkpoint'){check(visual&&!x.done);fresh(x);return {ok:true};}
      if(cmd.op==='confirm'){
        check(x.done);fresh(x);stop();return {ok:true};
      }
      check(cmd.op==='activate'&&!x.done&&typeof cmd.on==='boolean');
      x.done=true;
      const i=x.before.rows.findIndex(r=>r.text===cmd.text);
      check(i>=0&&x.before.rows.filter(r=>r.text===cmd.text).length===1);
      fresh(x);
      check(performance.now()-x.at<cmd.limit,'dispatch-expired');
      if(x.expected[i]!==cmd.on){
        x.expected[i]=cmd.on;
        x.target=x.before.controls[i];
        clicked=true;
        HTMLElement.prototype.click.call(x.target);
        x.target=null;
        check(x.seen.length===3,'draft-effect');
      }
      fresh(x);
      return {ok:true,clicked};
    }catch(e){
      return {ok:false,clicked,reason:['draft-effect','draft-changed','draft-instruction-changed','draft-image-overlap',
        'draft-table-ambiguous','draft-columns-ambiguous',
        'dispatch-expired'].includes(e.message)?e.message:'draft-unavailable'};
    }
  };
}

function rowsFrom(records){
  return records.map(({text,values})=>({text,values:Object.fromEntries(Object.entries(values).map(([k,v])=>{
    need(!['__proto__','constructor','prototype'].includes(k)&&textKey(k)===k,'draft-column');
    if(v==='true'||v==='false')return [k,v==='true'];
    if(/^-?(?:0|[1-9]\d*)$/.test(v)&&String(Number(v))===v&&Number.isSafeInteger(Number(v)))return [k,Number(v)];
    need(/^\d{4}-\d\d-\d\d$/.test(v),'draft-value');
    return [k,v]; // The row learner also validates the calendar and all types.
  }))}));
}
function binding(task,mapping){
  const {labelColumn,checkColumn}=mapping;
  need(textKey(labelColumn)===labelColumn&&textKey(checkColumn)===checkColumn,'draft-column');
  return Object.freeze({labelColumn,checkColumn,fields:describeRowSchema(task)});
}
async function inspectDraftTable({page,caption}={}){
  need(page&&typeof page.evaluateHandle==='function'&&textKey(caption)===caption&&!held.has(page));
  held.add(page);
  let handle;
  try{
    handle=await page.evaluateHandle(install,{discover:true,visual:false});
    const data=await handle.evaluate((fn,instruction)=>fn({op:'inspect',instruction}),caption);
    need(data.ok,data.reason);
    const rows=rowsFrom(data.rows);
    const mapping=binding({revision:0,instruction:caption,on:true,rows},data.mapping);
    return Object.freeze({status:'ready',mapping,rowCount:rows.length});
  }catch(e){
    const reason=/^(draft-[a-z-]+|invalid-row-task|invalid-switch-label)$/.test(e?.code)?e.code:'draft-unavailable';
    return Object.freeze({status:'handoff',reason});
  }finally{
    await handle?.dispose().catch(()=>{});held.delete(page);
  }
}
// The planner has no page authority. Late decisions cannot enqueue an
// activation. Await all renderer calls, even on a cancellation.
async function choose(plan,c){
  c.guard();
  let stop;
  const cancelled=new Promise((_,reject)=>{
    stop=()=>reject(Error('cancelled'));
    c.signal.addEventListener('abort',stop,{once:true});
  });
  try{return await Promise.race([plan.decide({signal:c.signal}),cancelled]);}
  finally{c.signal.removeEventListener('abort',stop);}
}
async function attachDraftTable({page,tableId,labelColumn,checkColumn,caption,discover=false,expectedMapping,memory,scope,decide,approve=()=>true,
  decideFromImage,allowScreenshots=false,reversibleDraft=false}={}){
  const visual=decideFromImage!==undefined;
  need(!visual||allowScreenshots===true,'screenshots-not-authorized');
  need(visual?decide===undefined&&typeof decideFromImage==='function'&&typeof page?.screenshot==='function':
    typeof decide==='function'&&allowScreenshots===false);
  need(reversibleDraft===true&&page&&typeof page.evaluateHandle==='function'&&!held.has(page)&&
    typeof discover==='boolean'&&(discover?
      tableId===undefined&&labelColumn===undefined&&checkColumn===undefined:
      expectedMapping===undefined&&typeof tableId==='string'&&/^[A-Za-z][a-zA-Z0-9_-]{0,95}$/.test(tableId)&&
      textKey(labelColumn)===labelColumn&&textKey(checkColumn)===checkColumn&&labelColumn!==checkColumn)&&
    (caption===undefined||textKey(caption)===caption)&&typeof approve==='function'&&!isProxy(approve));
  let pinned;
  if(expectedMapping!==undefined){
    need(discover&&expectedMapping&&typeof expectedMapping==='object');
    pinned=JSON.stringify(expectedMapping);
    need(typeof pinned==='string');
  }
  if(memory===undefined)need(scope===undefined,'draft-memory-scope');
  else{
    let normalized;
    try{normalized=textKey(scope);}catch{need(false,'draft-memory-scope');}
    need(scope===normalized,'draft-memory-scope');
  }
  const lease=memory===undefined?undefined:acquire(memory);
  held.add(page);
  let handle,context,habit,host,serial=0,closed=false,inspect=false,last;
  const invoke=cmd=>handle.evaluate((fn,data)=>fn(data),cmd);
  const pilot={async runPlanned(plan){
    const c=context;
    const result=(status,reason)=>({status,reason,dispatched:c.sent,timing:{delivered:c.delivered}});
    try{
      const goal=await choose(plan,c);
      c.guard();
      need(goal&&plan.expectedLabels.includes(goal.text),'draft-declined');
      c.delivered=true;
      // Conservatively subtract the whole initial round trip from the
      // page-side budget. Do not assume shared host and browser clocks.
      c.sent=null;
      const effect=await invoke({op:'activate',text:goal.text,on:goal.on,limit:c.remaining});
      c.sent=effect.clicked;
      need(effect.ok,effect.reason);
      c.guard(false);
      const confirmed=await invoke({op:'confirm'});
      need(confirmed.ok,confirmed.reason);c.cleaned=true;
      c.guard(false);
      return result(c.sent?'changed':'already');
    }catch(e){
      return result(c.sent===false?'handoff':'inspect',c.reason(e));
    }
  }};
  try{
    handle=await page.evaluateHandle(install,{tableId,labelColumn,checkColumn,visual,discover});
    host={pilot,revision:()=>serial,
      approve:(task,goal,opts)=>approve(task,goal,discover?Object.freeze({...opts,mapping:context.mapping}):opts),
      decide:async(task,opts)=>{
      const c=context,at=performance.now();
      try{
        if(visual)return await visualChoice({page,agent:decideFromImage,task,ctx:c,
          check:()=>invoke({op:'checkpoint'}),signal:opts.signal,labelColumn:c.mapping.labelColumn,checkColumn:c.mapping.checkColumn});
        return await decide(task,opts);
      }
      finally{c.decisionMs=performance.now()-at;}
    }};
    habit=createRowHabit(host);
  }catch(e){lease?.release();held.delete(page);await handle?.dispose().catch(()=>{});throw e;}
  async function run({instruction,on,reuseChoice=false,signal,dispatchWithinMs=30000}={}){
    need(!context&&!closed&&!inspect,'draft-session-unavailable');
    need(textKey(instruction)===instruction&&typeof on==='boolean'&&typeof reuseChoice==='boolean'&&
      (signal===undefined||signal instanceof AbortSignal)&&Number.isSafeInteger(dispatchWithinMs)&&
      dispatchWithinMs>0&&dispatchWithinMs<=1800000);
    const start=performance.now(),elapsed=()=>performance.now()-start;
    const ctl=new AbortController(),abort=()=>ctl.abort();
    if(signal?.aborted)abort();
    else signal?.addEventListener('abort',abort,{once:true});
    const timer=setTimeout(abort,dispatchWithinMs);
    const c=context={signal:ctl.signal,sent:false,delivered:false,
      guard(before=true){
        if(before)lease?.guard();
        need(!signal?.aborted,'aborted');
        if(before)need(!ctl.signal.aborted&&elapsed()<dispatchWithinMs,'dispatch-expired');
      },
      reason(e){
        if(signal?.aborted)return 'aborted';
        if(c.sent===false&&ctl.signal.aborted)return 'dispatch-expired';
        if(visual&&/^harness-(unavailable|answer|failed|isolation|protocol|timeout|overflow)$/.test(e?.code))return e.code;
        return /^(draft-[a-z-]+|dispatch-expired|invalid-row-task|invalid-switch-label)$/.test(e?.code)?e.code:'draft-unavailable';
      }};
    let r;
    try{
      if(visual)c.visual={calls:0,captures:0,agentMs:0,captureMs:0};
      c.guard();
      const data=await invoke({op:'begin',instruction:caption??instruction});
      c.guard();need(data.ok,data.reason);
      c.area=data.area;
      c.remaining=dispatchWithinMs-elapsed();
      const task={revision:++serial,instruction,on,rows:rowsFrom(data.rows)};
      c.mapping=(discover||lease)?binding(task,data.mapping):data.mapping;
      if(discover){
        const key=JSON.stringify(c.mapping);
        pinned??=key;
        need(key===pinned,'draft-mapping-changed');
      }
      if(lease){
        const surface=[scope,data.href,tableId??null,caption??instruction,visual];
        r=await lease.run(host,{task,reuseChoice},{surface,mapping:c.mapping});
        const {rule,verified,candidates,shadows,localSinceAudit,stage}=r.choice;
        last=Object.freeze({rule,verified,candidates,shadows,localSinceAudit,stage});
      }else r=await habit.run({task,reuseChoice});
    }catch(e){
      r={status:c.sent===false?'handoff':'inspect',dispatched:c.sent,reason:c.reason(e)};
    }finally{
      clearTimeout(timer);
      signal?.removeEventListener('abort',abort);
      // Agent answers can be discarded. A pending Playwright read must
      // finish before the same document can serve another request.
      if(c.pendingRead)await c.pendingRead.catch(()=>{});
      try{if(!c.cleaned)await invoke({op:'stop'});}
      catch{r={...r,status:'inspect',reason:'draft-detached'};}
      inspect=r.status==='inspect';
      if(inspect)lease?.review();
      context=undefined;
    }
    return Object.freeze({...r,...(discover&&c.mapping?{mapping:c.mapping}:{}),...(visual?{visual:Object.freeze({...c.visual})}:{}),route:'native-checkbox',decisionMs:c.decisionMs,wallMs:elapsed()});
  }
  async function close(){
    need(!context,'draft-session-unavailable');
    if(closed)return;
    closed=true;habit.close();
    try{await invoke({op:'stop'});}catch{/* Original document may be gone. */}
    finally{held.delete(page);lease?.release();await handle.dispose().catch(()=>{});}
  }
  return Object.freeze({run,close,counts:()=>!closed&&last?last:habit.counts()});
}
module.exports={attachDraftTable,inspectDraftTable};
