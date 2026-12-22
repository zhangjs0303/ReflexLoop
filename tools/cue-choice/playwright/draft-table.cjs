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

const install=require('./draft-dom.cjs');

// Only the host can declare an interchangeable record segment. Bind the
// full URL for each transaction, and share only evidence across records.
function recordURL(route,id){
  const code='draft-record-invalid';
  if(route===undefined){need(id===undefined,code);return;}
  need(typeof route==='string'&&route.length<=512&&typeof id==='string'&&
    /^(?:[0-9]{1,32}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/.test(id),code);
  const parts=route.split('/');
  need(parts.length>=5&&parts[0]==='https:'&&parts[1]===''&&
    /^[a-z0-9.-]+(?::[0-9]{1,5})?$/.test(parts[2])&&
    parts.indexOf('{id}')>=4&&parts.indexOf('{id}')===parts.lastIndexOf('{id}')&&
    parts.slice(3).every(p=>p==='{id}'||/^[a-zA-Z0-9_-]+$/.test(p)),code);
  const url=route.replace('{id}',id);
  need(URL.canParse(url)&&new URL(url).href===url,code);
  return url;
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
  return Object.freeze({labelColumn,checkColumn,fields:describeRowSchema(task),
    ...(mapping.radioGroup===undefined?{}:{radioGroup:mapping.radioGroup})});
}
// This is a host-authorized correspondence, never a page instruction.
// Only the memory lookup sees source names. Policy and UI keep target data.
function copyColumns(input){
  const code='draft-transfer-columns';
  function list(x,lo,hi){
    need(!isProxy(x)&&Array.isArray(x)&&x.length>=lo&&x.length<=hi,code);
    return Array.from({length:x.length},(_,i)=>Object.getOwnPropertyDescriptor(x,i)?.value);
  }
  const pairs=list(input,3,10).map(pair=>Object.freeze(list(pair,2,2)));
  for(const i of [0,1]){
    const names=pairs.map(p=>p[i]);
    need(names.every(n=>textKey(n)===n&&!['__proto__','prototype','constructor'].includes(n))&&
      new Set(names.map(n=>n.toLowerCase())).size===names.length,code);
  }
  for(const [to,from] of pairs){
    need(!pairs.some(([other])=>other!==to&&other.toLowerCase()===from.toLowerCase()),code);
  }
  return Object.freeze(pairs);
}
function asSource(task,mapping,pairs){
  const names=[mapping.labelColumn,mapping.checkColumn,...mapping.fields.map(f=>f.column)];
  need(names.length===pairs.length&&names.every((n,i)=>n===pairs[i][0]),'draft-transfer-columns');
  return {...task,rows:task.rows.map(({text,values})=>({text,
    values:Object.fromEntries(pairs.slice(2).map(([to,from])=>[from,values[to]]))}))};
}
async function inspectDraftTable({page,caption,radioGroup}={}){
  need(page&&typeof page.evaluateHandle==='function'&&textKey(caption)===caption&&!held.has(page));
  need(radioGroup===undefined||textKey(radioGroup)===radioGroup,'invalid-radio-group');
  held.add(page);
  let handle;
  try{
    handle=await page.evaluateHandle(install,{discover:true,visual:false,radioGroup});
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
async function attachDraftTable({page,tableId,labelColumn,checkColumn,caption,discover=false,expectedMapping,memory,scope,decide,approve,
  recordRoute,transferFrom,transferColumns,radioGroup,relativeChoice=false,agentStep,verifyObserved,agentOwnsInput=false,
  decideFromImage,imageAvailable=true,labelOnly=false,allowScreenshots=false,reversibleDraft=false}={}){
  const visual=decideFromImage!==undefined,watching=agentStep!==undefined;
  const radio=radioGroup!==undefined;
  const transfer=transferFrom!==undefined;
  if(transfer)need(recordRoute!==undefined&&typeof transferFrom==='string'&&
    transferFrom!==recordRoute&&!radio&&caption!==undefined,'draft-transfer-invalid');
  need(transferColumns===undefined||transfer,'draft-transfer-columns');
  const pairs=transferColumns===undefined?null:copyColumns(transferColumns);
  need(typeof relativeChoice==='boolean'&&(!relativeChoice||radio),'invalid-relative-choice');
  need(!radio||discover===true&&textKey(radioGroup)===radioGroup&&typeof approve==='function','invalid-radio-group');
  need(watching?agentOwnsInput===true&&!visual&&decide===undefined&&discover===true&&
    [agentStep,verifyObserved,approve].every(fn=>typeof fn==='function'&&!isProxy(fn)):
    agentOwnsInput===false&&verifyObserved===undefined,'invalid-draft-agent');
  if(recordRoute!==undefined)need(memory!==undefined&&discover===true&&typeof approve==='function',
    'invalid-record-policy');
  if(approve===undefined)approve=()=>true;
  need(typeof imageAvailable==='boolean'&&(imageAvailable||visual));
  need(typeof labelOnly==='boolean'&&(!labelOnly||visual));
  need(!visual||allowScreenshots===true,'screenshots-not-authorized');
  need(visual?decide===undefined&&typeof decideFromImage==='function'&&typeof page?.screenshot==='function':
    (watching||typeof decide==='function')&&allowScreenshots===false);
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
      if(c.external){
        need(c.sent===true&&c.observed===goal.text,'draft-agent-action');
      }else{
        c.sent=null;
        const effect=await invoke({op:'activate',text:goal.text,on:goal.on,limit:c.remaining});
        c.sent=effect.clicked;
        need(effect.ok,effect.reason);
      }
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
    handle=await page.evaluateHandle(install,{tableId,labelColumn,checkColumn,visual,discover,radioGroup});
    host={pilot,revision:()=>serial,
      approve:(task,goal,opts)=>(context.external?verifyObserved:approve)(context.policyTask??task,goal,discover?Object.freeze({...opts,mapping:context.policyMapping}):opts),
      decide:async(task,opts)=>{
      const c=context,at=performance.now();
      try{
        // Transferred rows cannot call an agent or create teacher evidence.
        need(!transfer,'draft-transfer-unresolved');
        if(watching){
          const armed=await invoke({op:'arm',on:task.on,limit:c.remaining});
          c.guard();need(armed.ok,armed.reason);
          c.external=true;c.sent=null;
          // The agent already owns its input. Never retry it or trust
          // a reported label. A failed or late callback requires review.
          await agentStep(Object.freeze({instruction:task.instruction,on:task.on}),opts);
          c.guard();
          const seen=await invoke({op:'observed'});
          c.guard();need(seen.ok,seen.reason);
          c.sent=true;c.observed=seen.text;
          return seen.text;
        }
        need(imageAvailable,'draft-image-unavailable');
        if(visual)return await visualChoice({page,agent:decideFromImage,labelOnly,radio,task,ctx:c,
          check:()=>invoke({op:'checkpoint'}),signal:opts.signal,labelColumn:c.mapping.labelColumn,checkColumn:c.mapping.checkColumn});
        return await decide(task,opts);
      }
      finally{c.decisionMs=performance.now()-at;}
    }};
    habit=createRowHabit(host);
  }catch(e){lease?.release();held.delete(page);await handle?.dispose().catch(()=>{});throw e;}
  async function run({instruction,on,reuseChoice=false,signal,recordId,dispatchWithinMs=30000}={}){
    need(!context&&!closed&&!inspect,'draft-session-unavailable');
    need((!radio||on===true)&&textKey(instruction)===instruction&&typeof on==='boolean'&&typeof reuseChoice==='boolean'&&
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
      const expectedHref=recordURL(recordRoute,recordId);
      if(transfer)need(reuseChoice&&recordURL(transferFrom,recordId)!==expectedHref,'draft-transfer-invalid');
      const data=await invoke({op:'begin',instruction:caption??instruction,...(expectedHref?{expectedHref}:{})});
      c.guard();need(data.ok,data.reason);
      need(!expectedHref||data.href===expectedHref,'draft-record-mismatch');
      c.area=data.area;
      c.remaining=dispatchWithinMs-elapsed();
      const task={revision:++serial,instruction,on,rows:rowsFrom(data.rows)};
      c.mapping=(discover||lease)?binding(task,data.mapping):data.mapping;
      c.policyMapping=c.mapping;
      if(radio){
        need(c.mapping.radioGroup===radioGroup&&task.rows.filter(r=>r.text===data.previousSelection).length===1,
          'draft-radio-group');
        c.policyMapping=Object.freeze({...c.mapping,previousSelection:data.previousSelection});
      }
      if(expectedHref)c.policyMapping=Object.freeze({...c.policyMapping,recordId});
      if(transfer)c.policyMapping=Object.freeze({...c.policyMapping,transferURL:expectedHref});
      if(discover){
        const key=JSON.stringify(c.mapping);
        pinned??=key;
        need(key===pinned,'draft-mapping-changed');
      }
      let lookup=task,shape=c.mapping;
      if(pairs){
        lookup=asSource(task,c.mapping,pairs);
        shape=binding(lookup,{labelColumn:pairs[0][1],checkColumn:pairs[1][1]});
        c.policyMapping=Object.freeze({...c.policyMapping,sourceColumns:pairs});
        c.policyTask=Object.freeze({...task,rows:Object.freeze(task.rows.map(row=>
          Object.freeze({text:row.text,values:Object.freeze(row.values)})))});
      }
      const request={task:lookup,reuseChoice,...(relativeChoice?{previousSelection:data.previousSelection}:{})};
      if(lease){
        const address=expectedHref?['record-v1',transferFrom??recordRoute]:data.href;
        const surface=[scope,address,tableId??null,caption??instruction,watching?'observed-agent-v1':visual];
        if(radio)surface.push('radio',radioGroup);
        if(relativeChoice)surface.push('relative-v1');
        r=await lease.run(host,request,{surface,mapping:shape,transfer});
        const {rule,verified,candidates,shadows,localSinceAudit,stage}=r.choice;
        last=Object.freeze({rule,verified,candidates,shadows,localSinceAudit,stage,
          ...(relativeChoice?{contrast:r.choice.contrast}:{})});
      }else r=await habit.run(request);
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
    return Object.freeze({...r,...(discover&&c.mapping?{mapping:c.mapping}:{}),...(visual?{visual:Object.freeze({...c.visual})}:{}),...(watching?{executor:c.external?'agent':c.sent?'local':'none'}:{}),route:radio?'native-radio':'native-checkbox',decisionMs:c.decisionMs,wallMs:elapsed()});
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
