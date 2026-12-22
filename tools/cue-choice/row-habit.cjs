'use strict';
// Infer which label an upstream agent selects. The host provides a complete
// task table, never a winning row. All expressions are inert data. No eval,
// generated code, remote calls, storage or mouse access in this module.
const {isProxy,isPromise}=require('node:util/types');
const {createHash}=require('node:crypto');
const {textKey}=require('./switch-map.cjs');
const need=(ok,code='invalid-row-task')=>{if(!ok)throw Object.assign(Error(code),{code});};
const freeze=Object.freeze;
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
function record(input,keys){
  need(input&&typeof input==='object'&&!isProxy(input)&&Object.getPrototypeOf(input)===Object.prototype);
  const props=Object.getOwnPropertyDescriptors(input),names=Reflect.ownKeys(props);
  need(names.length>0&&names.length<=8&&(!keys||names.length===keys.length));
  const pairs=names.map(name=>{
    need(typeof name==='string'&&(!keys||keys.includes(name))&&props[name].enumerable&&
      Object.hasOwn(props[name],'value'));
    return [name,props[name].value];
  });
  return freeze(Object.fromEntries(pairs));
}
function type(value){
  if(typeof value==='boolean')return 'flag';
  if(Number.isSafeInteger(value))return 'number';
  need(typeof value==='string'&&/^\d{4}-\d\d-\d\d$/.test(value)&&
    Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value);
  return 'date';
}
function snapshot(source,previousSelection){
  const {instruction,on,rows,revision}=record(source,['instruction','on','rows','revision']);
  textKey(instruction);
  need(typeof on==='boolean'&&Number.isSafeInteger(revision)&&revision>=0&&
    !isProxy(rows)&&Array.isArray(rows)&&rows.length>=2&&rows.length<=16);
  let schema;
  const table=Array.from({length:rows.length},(_,i)=>{
    const {text,values}=record(Object.getOwnPropertyDescriptor(rows,i)?.value,['text','values']);
    textKey(text);
    const data=record(values),columns=Object.keys(data).sort().map(k=>{
      need(k.length<=48&&textKey(k)===k);
      return [k,type(data[k])];
    });
    schema??=columns;
    need(JSON.stringify(columns)===JSON.stringify(schema));
    return freeze({text,values:data});
  });
  need(new Set(table.map(r=>textKey(r.text).toLowerCase())).size===table.length);
  const relative=previousSelection!==undefined;
  const start=relative?table.findIndex(r=>r.text===previousSelection):-1;
  need(!relative||on&&start>=0,'invalid-row-origin');
  const task=freeze({instruction,on,revision,rows:freeze(table),...(relative?{previousSelection}:{})});
  const identity=digest(relative?['relative-v1',instruction,on,schema]:[instruction,on,schema]);
  // The task revision, labels and object insertion order are not variation.
  const values=table.map(r=>schema.map(([k])=>r.values[k]));
  const input=digest(relative?[values,start]:values);
  const layout=relative?digest([table.map(r=>r.text),values]):undefined;
  const content=relative?digest(values):undefined;
  return {task,identity,input,schema,relative,start,layout,content};
}
const movement=op=>['next','previous','higher','lower'].includes(op);
function programs(schema,relative){
  const out=[];
  const filters=[null];
  for(const [key,t] of schema)if(t==='flag'){
    for(const value of [false,true]){
      const where={key,value};
      filters.push(where);out.push({op:'only',where});
    }
  }
  for(const [key,t] of schema)if(t!=='flag'){
    for(const where of filters)for(const op of ['min','max'])out.push({op,key,where});
  }
  if(relative){
    for(const where of filters){
      for(const op of ['next','previous'])out.push({op,where});
      for(const [key,t] of schema)if(t!=='flag'){
        for(const op of ['higher','lower'])out.push({op,key,where});
      }
    }
  }
  return out;
}
function select(rule,rows,start){
  const {where,key,op}=rule;
  const eligible=r=>!where||r.values[where.key]===where.value;
  if(op==='next'||op==='previous'){
    const step=op==='next'?1:-1;
    for(let i=start+step;i>=0&&i<rows.length;i+=step)if(eligible(rows[i]))return rows[i].text;
    return;
  }
  let pool=where?rows.filter(eligible):rows;
  if(op==='higher'||op==='lower'){
    const current=rows[start].values[key];
    pool=pool.filter(r=>op==='higher'?r.values[key]>current:r.values[key]<current);
  }
  if(op==='only')return pool.length===1?pool[0].text:undefined;
  if(!pool.length)return;
  const ascending=op==='min'||op==='higher';
  const best=pool.filter(r=>pool.every(q=>ascending?r.values[key]<=q.values[key]:r.values[key]>=q.values[key]));
  return best.length===1?best[0].text:undefined;
}
function empty(identity,relative=false){
  return {identity,...(relative?{origins:new Map(),contrast:false}:{}),seen:0,examples:new Set(),checks:0,uses:0,ready:false,frozen:false,rules:[]};
}
function resetChecks(s){
  s.ready=false;s.checks=0;s.uses=0;s.shadow=undefined;
}
// Store the agreement of each schema-derived program, never its output.
// An absent min/max prediction is different from a counterexample.
function evidence(frame,text){
  const {task:{rows},schema,input,start,relative,layout}=frame;
  const votes=programs(schema,relative).map(rule=>{
    const guess=select(rule,rows,start);
    if(relative)return guess===text?'y':'n';
    return guess===text?'y':guess===undefined&&rule.op!=='only'?'-':'n';
  }).join('');
  return {input,...(relative?{layout,content:frame.content,origin:digest(start)}:{}),name:digest(text),slot:digest(rows.findIndex(r=>r.text===text)),votes};
}
const fingerprint=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const validHistory=ok=>need(ok,'draft-invalid-history');
function reduce(s,schema,e){
  if(e==='veto'){resetChecks(s);s.frozen=true;return;}
  if(e==='reset'){resetChecks(s);return;}
  validHistory(!s.frozen);
  if(e==='local'){
    validHistory(s.ready&&s.uses<5);
    s.uses++;return;
  }
  const relative=!!s.origins;
  const list=programs(schema,relative);
  validHistory(e&&Object.keys(e).length===(relative?7:4)&&fingerprint(e.name)&&fingerprint(e.slot)&&
    fingerprint(e.input)&&typeof e.votes==='string'&&e.votes.length===list.length&&
    /^[yn-]+$/.test(e.votes)&&list.every((p,i)=>p.op!=='only'||e.votes[i]!=='-'));
  const {input,name,slot,votes}=e;
  if(relative)validHistory(fingerprint(e.content)&&fingerprint(e.layout)&&fingerprint(e.origin)&&!votes.includes('-'));
  if(!s.seen){
    // Exactly one fixed slot and one fixed name match the first choice.
    s.rules=[{op:'name',value:name},{op:'slot',value:slot},...list.map((p,i)=>({...p,i}))];
  }
  const solo=s.rules.length===1;
  const fresh=!s.examples.has(input);
  if(fresh&&s.examples.size>=256){resetChecks(s);s.frozen=true;return;}
  s.examples.add(input);
  // Only matched tables with distinct starting rows AND different
  // verified destinations establish dependence on the starting state.
  const priorContrast=s.contrast;
  if(relative&&!s.contrast){
    const prior=s.origins.get(e.layout);
    if(prior&&prior.origin!==e.origin&&prior.slot!==slot){
      s.contrast=true;s.origins.clear();
    }else if(!prior&&s.origins.size<256)s.origins.set(e.layout,{origin:e.origin,slot});
  }
  s.rules=s.rules.filter(rule=>rule.op==='name'?rule.value===name:
    rule.op==='slot'?rule.value===slot:votes[rule.i]!=='n');
  s.seen++;
  if(!s.rules.length){s.frozen=true;resetChecks(s);return;}
  if(!solo){resetChecks(s);return;}
  const rule=s.rules[0];
  const learnable=relative?priorContrast&&movement(rule.op):['min','max','only'].includes(rule.op);
  if(!learnable||votes[rule.i]!=='y'){resetChecks(s);return;}
  if(s.ready){s.uses=0;return;}
  if(!fresh)return;
  if(!s.shadow){s.shadow={input,name,slot,origin:e.origin,content:e.content};s.checks=1;}
  else if(s.shadow.input!==input&&s.shadow.slot!==slot&&s.shadow.name!==name&&
      (!relative||s.shadow.origin!==e.origin&&s.shadow.content!==e.content)){
    s.checks=2;s.ready=true;s.uses=0;
  }
}
function createRowHabit(options){return createRecordedRowHabit(options);}
function createRecordedRowHabit(options,journal){return makeHabit(options,journal);}
function makeHabit({pilot,revision,decide,approve}={},journal,library,store){
  need(typeof pilot?.runPlanned==='function'&&[revision,decide,approve].every(f=>typeof f==='function'&&!isProxy(f)),
    'invalid-row-host');
  let s=empty(),busy=false,closed=false;
  function bind(frame){
    if(library){
      // A screenshot reveals the typed schema only after OCR. Select the
      // memory here, before any decision, never from headers alone.
      if(store){
        store.current();
        let events=store.entries.get(frame.identity);
        if(!events&&store.entries.size<8){
          events=[];store.entries.set(frame.identity,events);
        }
        s=library.get(frame.identity)??empty(frame.identity);
        if(!events)return;
        if(!library.has(frame.identity)){
          for(const event of events)reduce(s,frame.schema,event);
          s.recheck=s.ready;
          library.set(frame.identity,s);
        }
        need(events.length<256,'choice-history-full');
        s.log=events;
        return;
      }
      s=library.get(frame.identity)??empty(frame.identity);
      if(library.size<8)library.set(frame.identity,s);
      return;
    }
    if(s.identity===frame.identity)return;
    if(!journal){s=empty(frame.identity,frame.relative);return;}
    validHistory(!s.identity&&(!journal.identity||journal.identity===frame.identity));
    const candidate=empty(frame.identity,frame.relative);
    for(const event of journal.events)reduce(candidate,frame.schema,event);
    journal.identity=frame.identity;s=candidate;
  }
  function update(frame,event){
    reduce(s,frame?.schema,event);
    if(journal&&s.identity)journal.events.push(event);
    if(s.log&&s.log.length<256)s.log.push(event);
    if(!s.ready)s.recheck=false;
  }
  function ruleSummary(){
    if(s.rules.length!==1||s.frozen)return;
    const {op,key,where}=s.rules[0];
    return freeze({op,...(key?{key}:{}),...(where?{where:freeze({...where})}:{})});
  }
  const counts=()=>freeze({...(s.origins?{contrast:s.contrast}:{}),rule:ruleSummary(),verified:s.seen,candidates:s.rules.length,shadows:s.checks,localSinceAudit:s.uses,
    stage:closed?'closed':s.frozen?'frozen':s.recheck?'recheck':s.ready?'ready':s.rules.length===1?'shadow':s.seen?'ambiguous':'cold'});
  function close(){need(!busy,'row-busy');closed=true;library?.clear();s=empty();}
  async function run({task:raw,previousSelection,loadRows,reuseChoice=false,allowLocal=false,timeoutMs,dispatchWithinMs,signal}={}){
    need(!closed&&!busy,'row-unavailable');
    need(typeof reuseChoice==='boolean'&&typeof allowLocal==='boolean');
    const lazy=loadRows!==undefined;
    need(!lazy||typeof loadRows==='function'&&!isProxy(loadRows));
    need(previousSelection===undefined||!library&&!lazy,'invalid-row-origin');
    let frame=lazy?undefined:snapshot(raw,previousSelection);
    const seed=lazy?record(raw,['revision','instruction','on']):frame.task;
    const version=seed.revision;
    need(Number.isSafeInteger(version)&&version>=0);
    busy=true;
    // A failure before the new frame is bound must not reset the previous
    // instruction. Overflow requests always start from a fresh empty state.
    if(library)s=empty();
    try{
      let local=false,rechecking=false,confirmed=false,conflict=false;
      let selected,approved=false,source='none',veto=false;
      // Pin the caller's revision before any observation. Once changed,
      // even a brief mismatch cannot be repaired by changing it back.
      let bound=false,revoked;
      const current=()=>{
        if(revoked!==undefined)return revoked;
        const value=revision();
        if(isPromise(value)){value.catch(()=>{});return revoked=-1;}
        if(value!==version)return revoked=bound&&Number.isSafeInteger(value)?value:-1;
        bound=true;
        return value;
      };
      const plan=async({signal})=>{
        if(signal.aborted||current()!==version)return;
        if(lazy){
          const rows=await loadRows({signal});
          if(signal.aborted||current()!==version)return;
          frame=snapshot({...seed,rows});
        }
        const {task}=frame;
        bind(frame);
        const rule=s.ready?s.rules[0]:undefined;
        const predicted=rule&&select(rule,task.rows,frame.start);
        rechecking=!!s.recheck;
        local=!!(reuseChoice&&predicted&&s.uses<5&&!rechecking);
        source=local?'local':'agent';
        const text=local?predicted:await decide(task,{signal});
        if(signal.aborted||current()!==version||typeof text!=='string'||!task.rows.some(r=>r.text===text))return;
        // On restart or mandatory audit a promoted rule is a prediction.
        // Do not send a disputed row to approval or the input adapter.
        if((store||frame.relative)&&!local&&predicted&&predicted!==text){conflict=veto=true;return;}
        confirmed=!!(rechecking&&predicted===text&&!s.examples.has(frame.input));
        store?.current();
        selected=freeze({text,on:task.on});
        // The independent host check sees no teacher route or winning rule.
        const ok=await approve(task,selected,{signal});
        if(signal.aborted||current()!==version)return;
        if(ok!==true){veto=true;return;}
        store?.current();
        approved=true;
        return selected;
      };
      const labels=()=>frame.task.rows.map(r=>r.text);
      const result=await pilot.runPlanned({decide:plan,revision:current,
        ...(lazy?{readLabels:labels}:{expectedLabels:labels()}),
        allowLocal,timeoutMs,dispatchWithinMs,signal});
      const accepted=approved&&!result.pendingHost&&result.timing?.delivered===true&&
        ((result.status==='changed'&&result.dispatched===true)||(result.status==='already'&&!result.dispatched));
      if(veto||result.status==='inspect'||result.pendingHost){
        update(frame,'veto');
      }else if(!accepted){
        update(frame,'reset');
      }else if(local){
        update(frame,'local');
      }else if(!s.frozen){
        update(frame,evidence(frame,selected.text));
        if(confirmed)s.recheck=false;
      }
      return freeze({...result,choice:freeze({source,veto,accepted,...counts(),
        ...(store?{rechecking,conflict}:frame?.relative?{conflict}:{}),
        ...(library?{retained:library.has(s.identity)}:{})})});
    }catch(e){update(frame,'reset');throw e;}
    finally{busy=false;}
  }
  return freeze({run,counts,close});
}
// A read-only adapter can validate the exact same types and names before
// asking an agent. No candidate, example or row value is returned.
function describeRowSchema(task){
  return freeze(snapshot(task).schema.map(([column,kind])=>freeze({column,kind})));
}
// One owner session, several exact instructions. Never evict a veto or
// pending audit to make room. An overflow request receives no local rule.
function createRowLibrary(options,store){return makeHabit(options,undefined,new Map(),store);}
module.exports={createRowHabit,createRecordedRowHabit,describeRowSchema,createRowLibrary};
