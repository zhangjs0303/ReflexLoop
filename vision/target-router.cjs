'use strict';
// A trusted host publishes the complete set of currently visible, authorized,
// reversible text controls. No names, rectangles or example targets are in
// the teacher prompt. Only the host has a handle for actual input.
const {isProxy}=require('node:util/types');
const {performance}=require('node:perf_hooks');
const {options}=require('./vision-router.cjs');
const {attachVisionDriver}=require('./agent-driver.cjs');

function requireData(ok){if(!ok)throw Error('invalid-target-data');}
function record(raw,names,partial=false){
  requireData(raw&&typeof raw==='object'&&!isProxy(raw)&&Object.getPrototypeOf(raw)===Object.prototype);
  const props=Object.getOwnPropertyDescriptors(raw),keys=Reflect.ownKeys(props);
  requireData((partial||keys.length===names.length)&&keys.every(k=>names.includes(k)&&
    props[k].enumerable&&Object.hasOwn(props[k],'value')));
  return Object.fromEntries(keys.map(k=>[k,props[k].value]));
}
function valid(text){
  return typeof text==='string'&&text.length>0&&text.length<=256&&text.trim()===text&&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(text);
}
function response(value){
  const r=record(value,['op','text'],true);
  requireData(Object.hasOwn(r,'op'));
  if(r.op==='stop'&&!Object.hasOwn(r,'text'))return null;
  requireData(r.op==='select'&&Object.hasOwn(r,'text')&&valid(r.text));
  return r.text;
}
function targets(raw,width,height){
  requireData(!isProxy(raw)&&Array.isArray(raw)&&Object.getPrototypeOf(raw)===Array.prototype&&
    raw.length>=1&&raw.length<=128&&Reflect.ownKeys(raw).length===raw.length+1);
  const names=new Set(),out=[];
  for(let i=0;i<raw.length;i++){
    const d=Object.getOwnPropertyDescriptor(raw,i);
    requireData(d?.enumerable&&Object.hasOwn(d,'value'));
    const t=record(d.value,['text','x','y','width','height']);
    requireData(valid(t.text)&&[t.x,t.y,t.width,t.height].every(Number.isSafeInteger)&&
      t.x>=0&&t.y>=0&&t.width>=2&&t.height>=2&&t.x+t.width<=width&&t.y+t.height<=height);
    // Folding only *rejects* ambiguous inventories. It never licenses a
    // partial, case-insensitive, normalized, or fuzzy model answer.
    const key=t.text.normalize('NFKC').replace(/\s+/gu,' ');
    requireData(!names.has(key)&&!out.some(a=>a.x<t.x+t.width&&t.x<a.x+a.width&&
      a.y<t.y+t.height&&t.y<a.y+a.height));
    names.add(key);out.push(t);
  }
  return out;
}

function createTargetRouter(config){
  const c=record(config,['host','decide','readTargets','checkOutcome','measure','direct',
    'capacity','minAgentMs','listShadowMatches','auditEvery'],true);
  const {decide,readTargets,listShadowMatches=2,...common}=c;
  requireData(['host','decide','readTargets','checkOutcome'].every(k=>Object.hasOwn(c,k))&&
    [decide,readTargets,c.checkOutcome].every(f=>typeof f==='function'));
  // Reuse the shared option limits. The same mandatory host outcome check
  // applies on both paths, and only the decision may consume a model call.
  const {settings,policy}=options({...common,review:'agent'});
  requireData((listShadowMatches===1||listShadowMatches===2)&&
    !(policy.direct&&Object.hasOwn(c,'listShadowMatches')));
  const {host,measure=false,checkOutcome}=settings;
  requireData(typeof measure==='boolean');
  const meter=measure?require('./vision-timing.cjs').createMeter():undefined;
  const counts={decisions:0,targetReads:0,outcomeChecks:0};
  let wait=0;
  async function perform({png,click,signal,taskGoal:goal}){
    const frame={png,goal,width:png.readUInt32BE(16),height:png.readUInt32BE(20)};
    const start=performance.now();
    counts.decisions++;
    const ask=()=>decide(frame,{signal});
    const answer=await (meter?meter.phase('decisionMs',ask):ask());
    wait=performance.now()-start;
    const text=response(answer);
    if(text===null)return {op:'stop'};
    await click(text);
    return true; // Only a transport acknowledgement. receipt() must still verify.
  }
  async function locate({png,version},point,text,signal){
    const width=png.readUInt32BE(16),height=png.readUInt32BE(20);
    counts.targetReads++;
    let rows,inventory;
    try{rows=await readTargets({png:Buffer.from(png),version,width,height},{signal});}
    catch{return {status:'targets-unavailable'};}
    try{inventory=targets(rows,width,height);}
    catch{return {status:'invalid-inventory'};}
    const target=point?inventory.find(t=>point.x>=t.x&&point.x<t.x+t.width&&
      point.y>=t.y&&point.y<t.y+t.height):inventory.find(t=>t.text===text);
    if(!target)return {status:point?'point-not-authorized':'unmatched-text'};
    // A learned point is never snapped or corrected after the fact.
    return {status:'matched',target,action:point??{op:'click',x:target.x+Math.floor(target.width/2),
      y:target.y+Math.floor(target.height/2)}};
  }
  const driver=attachVisionDriver({host,perform,direct:policy.direct,verifyLocal:()=>true,
    checkOutcome(view){counts.outcomeChecks++;return checkOutcome(view);}
  },false,meter,{...policy,locate,listShadowMatches,agentWait:()=>wait});
  return Object.freeze({...driver,...meter?.expose(driver),counts:()=>Object.freeze({...counts})});
}
module.exports={createTargetRouter};

