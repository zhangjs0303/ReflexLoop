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
function programs(schema,rows,text){
  const out=[{op:'name',nameHash:digest(text)},...rows.map((_,index)=>({op:'slot',index}))];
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
  if(rule.op==='name')return rows.find(r=>digest(r.text)===rule.nameHash)?.text;
  if(rule.op==='slot')return rows[rule.index]?.text;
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
function teach(s,frame,text){
  const {task:{rows},schema,input}=frame;
  if(!s.seen){
    s.rules=programs(schema,rows,text);
  }
  const solo=s.rules.length===1;
  const fresh=!s.examples.has(input);
  if(fresh&&s.examples.size>=256){resetChecks(s);s.frozen=true;return;}
  s.examples.add(input);
  // A tie or empty filter is an abstention. It cannot eliminate a rival
  // on its own. Contradictory positive predictions are counterexamples.
  s.rules=s.rules.filter(rule=>{
    const guess=select(rule,rows);
    // Identity, slot and flag must point to a defined row on every example.
    if(rule.op==='only'||rule.op==='slot'||rule.op==='name')return guess===text;
    return guess===undefined||guess===text;
  });
  s.seen++;
  if(!s.rules.length){s.frozen=true;resetChecks(s);return;}
  if(!solo){resetChecks(s);return;}
  const rule=s.rules[0];
  if(!['min','max','only'].includes(rule.op)||select(rule,rows)!==text){resetChecks(s);return;}
  if(s.ready){s.uses=0;return;}
  if(!fresh)return;
  const index=rows.findIndex(r=>r.text===text);
  if(!s.shadow){s.shadow={input,nameHash:digest(text),index};s.checks=1;}
  else if(s.shadow.input!==input&&s.shadow.index!==index&&s.shadow.nameHash!==digest(text)){
    s.checks=2;s.ready=true;s.uses=0;
  }
}
function createRowHabit({pilot,revision,decide,approve}={}){
  need(typeof pilot?.runPlanned==='function'&&[revision,decide,approve].every(f=>typeof f==='function'&&!isProxy(f)),
    'invalid-row-host');
  let s=empty(),busy=false,closed=false;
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
        const {identity,task}=frame;
        if(identity!==s.identity)s=empty(identity);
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
        resetChecks(s);s.frozen=true;
      }else if(!accepted){
        resetChecks(s);
      }else if(local){
        s.uses++;
      }else if(!s.frozen){
        teach(s,frame,selected.text);
      }
      return freeze({...result,choice:freeze({source,veto,accepted,...counts()})});
    }catch(e){resetChecks(s);throw e;}
    finally{busy=false;}
  }
  return freeze({run,counts,close});
}
// A read-only adapter can validate the exact same types and names before
// asking an agent. No candidate, example or row value is returned.
function describeRowSchema(task){
  return freeze(snapshot(task).schema.map(([column,kind])=>freeze({column,kind})));
}
module.exports={createRowHabit,describeRowSchema};
