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


// Read only the data fields of an attested single-select group. Copy the full
// inventory across awaits. Neither callbacks nor the learner see mutable pins.
function snapshot(raw,width,height){
  const state=record(raw,['group','rows','selected','indicators','reference'],true);
  for(const k of ['group','rows','selected'])requireData(Object.hasOwn(state,k));
  const {group,selected}=state,rows=targets(state.rows,width,height);
  requireData(valid(group)&&rows.length>=2&&Number.isSafeInteger(selected)&&selected>=-1&&selected<rows.length);
  const reference=Object.hasOwn(state,'reference')?state.reference:null;
  requireData(!Object.hasOwn(state,'reference')||valid(reference));
  const boxes=Array(rows.length).fill(null);
  if(Object.hasOwn(state,'indicators')){
    const a=state.indicators;
    requireData(!isProxy(a)&&Array.isArray(a)&&Object.getPrototypeOf(a)===Array.prototype&&
      a.length===rows.length&&Reflect.ownKeys(a).length===a.length+1);
    for(const [i,row] of rows.entries()){
      const d=Object.getOwnPropertyDescriptor(a,i);
      requireData(d?.enumerable&&Object.hasOwn(d,'value'));
      if(d.value===null)continue;
      const box=record(d.value,['x','y','width','height']);
      requireData(Object.values(box).every(Number.isSafeInteger)&&
        box.width>=2&&box.height>=2&&contains(row,box));
      boxes[i]=box;
    }
  }
  return {group,selected,rows,boxes,reference};
}
function contains(r,b){
  return b.x>=r.x&&b.y>=r.y&&b.x+b.width<=r.x+r.width&&b.y+b.height<=r.y+r.height;
}
function samePanel(a,b){
  return a.group===b.group&&a.reference===b.reference&&
    require('node:util').isDeepStrictEqual(a.rows,b.rows)&&require('node:util').isDeepStrictEqual(a.boxes,b.boxes);
}

function createSelectionRouter(config){
  const c=record(config,['host','decide','readSelection','referenceGoal','verify','checkOutcome',
    'measure','direct','capacity','minAgentMs','listShadowMatches','auditEvery'],true);
  const {referenceGoal,verify,checkOutcome,readSelection,...options}=c;
  requireData(['host','readSelection','decide'].every(k=>Object.hasOwn(c,k))&&
    typeof readSelection==='function'&&typeof c.decide==='function');
  for(const k of ['verify','checkOutcome'])requireData(!Object.hasOwn(c,k)||typeof c[k]==='function');
  requireData(!Object.hasOwn(c,'referenceGoal')||require('./vision-router.cjs').validGoal(referenceGoal));
  requireData(referenceGoal||verify||checkOutcome);
  return build(options,{referenceGoal,verify,checkOutcome,readSelection});
}

function createTargetRouter(config){
  const c=record(config,['host','decide','readTargets','checkOutcome','measure','direct',
    'capacity','minAgentMs','listShadowMatches','auditEvery'],true);
  requireData(['host','decide','readTargets','checkOutcome'].every(k=>Object.hasOwn(c,k))&&
    [c.decide,c.readTargets,c.checkOutcome].every(f=>typeof f==='function'));
  return build(c);
}

function build(c,selection){
  const {decide,readTargets,listShadowMatches=2,...common}=c;
  const {settings,policy}=options({...common,review:'agent'});
  requireData((listShadowMatches===1||listShadowMatches===2)&&
    !(policy.direct&&Object.hasOwn(c,'listShadowMatches')));
  const {host,measure=false,checkOutcome}=settings;
  requireData(typeof measure==='boolean');
  const meter=measure?require('./vision-timing.cjs').createMeter():undefined;
  const counts={decisions:0,targetReads:0,outcomeChecks:0};
  if(selection)Object.assign(counts,{stateReads:0,reviews:0});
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
  async function readState({png,version},signal){
    signal.throwIfAborted();
    const width=png.readUInt32BE(16),height=png.readUInt32BE(20);
    counts.stateReads++;
    const raw=await selection.readSelection({png:Buffer.from(png),version,width,height},{signal});
    signal.throwIfAborted();
    return snapshot(raw,width,height);
  }
  async function locate(before,point,text,signal,goal){
    const {png,version}=before,width=png.readUInt32BE(16),height=png.readUInt32BE(20);
    counts.targetReads++;
    let initial,inventory;
    if(selection){
      try{initial=await readState(before,signal);}
      catch{return {status:'selection-unavailable'};}
      if(initial.selected!==-1)return {status:'already-selected'};
      inventory=initial.rows;
    }else{
      let rows;
      try{rows=await readTargets({png:Buffer.from(png),version,width,height},{signal});}
      catch{return {status:'targets-unavailable'};}
      try{inventory=targets(rows,width,height);}
      catch{return {status:'invalid-inventory'};}
    }
    const target=point?inventory.find(t=>point.x>=t.x&&point.x<t.x+t.width&&
      point.y>=t.y&&point.y<t.y+t.height):inventory.find(t=>t.text===text);
    if(!target)return {status:point?'point-not-authorized':'unmatched-text'};
    const result={status:'matched',target,action:point??{op:'click',x:target.x+Math.floor(target.width/2),
      y:target.y+Math.floor(target.height/2)}};
    if(!selection)return result;
    // Enforce the owner's declared contract *after* the independent proposal.
    // It can veto an answer. It never steers or repairs the proposed action.
    const i=inventory.indexOf(target),match=selection.referenceGoal===goal;
    if(match&&initial.reference!==target.text)return {status:'reference-mismatch'};
    const review=!match&&!selection.checkOutcome;
    if(review&&!selection.verify)return {status:'unverified-goal'};
    result.confirm=async(after,view,guard)=>{
      counts.outcomeChecks++;
      const method=match?'reference':review?'review':'owner';
      const reject=status=>({method,status});
      async function readback(){
        const final=await readState(after,signal);
        return samePanel(initial,final)&&final.selected===i;
      }
      try{
        const inspect=async()=>{
          if(!await readback())return false;
          const {rgbPlane}=require('./highlight.cjs');
          const change=require('./pixel-motion.cjs').extent(rgbPlane(before.png),rgbPlane(after.png));
          return !!change&&contains(target,change);
        };
        if(!(await (meter?meter.phase('outcomeMs',inspect):inspect())))return reject('selection-changed');
        guard();
        if(selection.checkOutcome||review){
          let yes;
          if(review){
            // The reviewer gets no inventory, answer, prior image or route.
            counts.reviews++;
            const ask=()=>selection.verify({goal,after:Buffer.from(after.png)},{signal});
            yes=await (meter?meter.phase('reviewMs',ask):ask());
          }else{
            const check=()=>selection.checkOutcome(view);
            yes=await (meter?meter.phase('localCheckMs',check):check());
          }
          if(yes!==true)return reject('outcome-rejected');
          guard();
          if(!await readback())return reject('selection-changed');
          guard();
        }
        const box=initial.boxes[i];
        let ticket;
        if(point&&box&&box.width<=40&&box.height<=40&&box.width*box.height*8<=target.width*target.height){
          ticket={row:target,box,used:false};
        }
        return {status:'confirmed',method,ticket};
      }catch{return reject('selection-unconfirmed');}
    };
    return result;
  }
  const driver=attachVisionDriver({host,perform,direct:policy.direct,verifyLocal:()=>true,
    ...(selection?{}:{checkOutcome(view){counts.outcomeChecks++;return checkOutcome(view);}})
  },false,meter,{...policy,locate,listShadowMatches,agentWait:()=>wait});
  return Object.freeze({...driver,...meter?.expose(driver),counts:()=>Object.freeze({...counts})});
}
module.exports={createTargetRouter,createSelectionRouter};
