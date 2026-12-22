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
function snapshot(source){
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
  const task=freeze({instruction,on,revision,rows:freeze(table)});
  const identity=digest([instruction,on,schema]);
  // The task revision, labels and object insertion order are not variation.
  const input=digest(table.map(r=>schema.map(([k])=>r.values[k])));
  return {task,identity,input,schema};
}
function programs(schema){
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
  return out;
}
function select(rule,rows){
  const {where,key,op}=rule;
  const pool=where?rows.filter(r=>r.values[where.key]===where.value):rows;
  if(op==='only')return pool.length===1?pool[0].text:undefined;
  if(!pool.length)return;
  const best=pool.filter(r=>pool.every(q=>op==='min'?r.values[key]<=q.values[key]:r.values[key]>=q.values[key]));
  return best.length===1?best[0].text:undefined;
}
function empty(identity){
  return {identity,seen:0,examples:new Set(),checks:0,uses:0,ready:false,frozen:false,rules:[]};
}
function resetChecks(s){
  s.ready=false;s.checks=0;s.uses=0;s.shadow=undefined;
}
// Store the agreement of each schema-derived program, never its output.
// An absent min/max prediction is different from a counterexample.
function evidence(frame,text){
  const {task:{rows},schema,input}=frame;
  const votes=programs(schema).map(rule=>{
    const guess=select(rule,rows);
    return guess===text?'y':guess===undefined&&rule.op!=='only'?'-':'n';
  }).join('');
  return {input,name:digest(text),slot:digest(rows.findIndex(r=>r.text===text)),votes};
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
  const list=programs(schema);
  validHistory(e&&Object.keys(e).length===4&&fingerprint(e.name)&&fingerprint(e.slot)&&
    fingerprint(e.input)&&typeof e.votes==='string'&&e.votes.length===list.length&&
    /^[yn-]+$/.test(e.votes)&&list.every((p,i)=>p.op!=='only'||e.votes[i]!=='-'));
  const {input,name,slot,votes}=e;
  if(!s.seen){
    // Exactly one fixed slot and one fixed name match the first choice.
    s.rules=[{op:'name',value:name},{op:'slot',value:slot},...list.map((p,i)=>({...p,i}))];
  }
  const solo=s.rules.length===1;
  const fresh=!s.examples.has(input);
  if(fresh&&s.examples.size>=256){resetChecks(s);s.frozen=true;return;}
  s.examples.add(input);
  s.rules=s.rules.filter(rule=>rule.op==='name'?rule.value===name:
    rule.op==='slot'?rule.value===slot:votes[rule.i]!=='n');
  s.seen++;
  if(!s.rules.length){s.frozen=true;resetChecks(s);return;}
  if(!solo){resetChecks(s);return;}
  const rule=s.rules[0];
  if(!['min','max','only'].includes(rule.op)||votes[rule.i]!=='y'){resetChecks(s);return;}
  if(s.ready){s.uses=0;return;}
  if(!fresh)return;
  if(!s.shadow){s.shadow={input,name,slot};s.checks=1;}
  else if(s.shadow.input!==input&&s.shadow.slot!==slot&&s.shadow.name!==name){
    s.checks=2;s.ready=true;s.uses=0;
  }
}
function createRowHabit(options){return createRecordedRowHabit(options);}
function createRecordedRowHabit({pilot,revision,decide,approve}={},journal){
  need(typeof pilot?.runPlanned==='function'&&[revision,decide,approve].every(f=>typeof f==='function'&&!isProxy(f)),
    'invalid-row-host');
  let s=empty(),busy=false,closed=false;
  function bind(frame){
    if(s.identity===frame.identity)return;
    if(!journal){s=empty(frame.identity);return;}
    validHistory(!s.identity&&(!journal.identity||journal.identity===frame.identity));
    const candidate=empty(frame.identity);
    for(const event of journal.events)reduce(candidate,frame.schema,event);
    journal.identity=frame.identity;s=candidate;
  }
  function update(frame,event){
    reduce(s,frame?.schema,event);
    if(journal&&s.identity)journal.events.push(event);
  }
  function ruleSummary(){
    if(s.rules.length!==1||s.frozen)return;
    const {op,key,where}=s.rules[0];
    return freeze({op,...(key?{key}:{}),...(where?{where:freeze({...where})}:{})});
  }
  const counts=()=>freeze({rule:ruleSummary(),verified:s.seen,candidates:s.rules.length,shadows:s.checks,localSinceAudit:s.uses,
    stage:closed?'closed':s.frozen?'frozen':s.ready?'ready':s.rules.length===1?'shadow':s.seen?'ambiguous':'cold'});
  function close(){need(!busy,'row-busy');closed=true;s=empty();}
  async function run({task:raw,loadRows,reuseChoice=false,allowLocal=false,timeoutMs,dispatchWithinMs,signal}={}){
    need(!closed&&!busy,'row-unavailable');
    need(typeof reuseChoice==='boolean'&&typeof allowLocal==='boolean');
    const lazy=loadRows!==undefined;
    need(!lazy||typeof loadRows==='function'&&!isProxy(loadRows));
    let frame=lazy?undefined:snapshot(raw);
    const seed=lazy?record(raw,['revision','instruction','on']):frame.task;
    const version=seed.revision;
    need(Number.isSafeInteger(version)&&version>=0);
    busy=true;
    try{
      let local=false;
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
        const predicted=rule&&select(rule,task.rows);
        local=!!(reuseChoice&&predicted&&s.uses<5);
        source=local?'local':'agent';
        const text=local?predicted:await decide(task,{signal});
        if(signal.aborted||current()!==version||typeof text!=='string'||!task.rows.some(r=>r.text===text))return;
        selected=freeze({text,on:task.on});
        // The independent host check sees no teacher route or winning rule.
        const ok=await approve(task,selected,{signal});
        if(signal.aborted||current()!==version)return;
        if(ok!==true){veto=true;return;}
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
      }
      return freeze({...result,choice:freeze({source,veto,accepted,...counts()})});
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
function createRowLibrary(options){
  const states=new Map();
  let busy=false,closed=false;
  async function run({task,allowLocal=false,reuseChoice=false,timeoutMs,dispatchWithinMs,signal}={}){
    need(!closed&&!busy,'row-unavailable');
    need(typeof allowLocal==='boolean'&&typeof reuseChoice==='boolean');
    const frame=snapshot(task);
    let habit=states.get(frame.identity);
    if(!habit){
      habit=createRowHabit(options);
      if(states.size<8)states.set(frame.identity,habit);
    }
    const retained=states.has(frame.identity);
    busy=true;
    try{
      const result=await habit.run({task:frame.task,allowLocal,reuseChoice:retained&&reuseChoice,
        timeoutMs,dispatchWithinMs,signal});
      return freeze({...result,choice:freeze({...result.choice,retained})});
    }finally{
      busy=false;
      if(!retained)habit.close();
    }
  }
  function close(){
    need(!busy,'row-busy');
    for(const habit of states.values())habit.close();
    states.clear();closed=true;
  }
  return freeze({run,close});
}
module.exports={createRowHabit,createRecordedRowHabit,describeRowSchema,createRowLibrary};
