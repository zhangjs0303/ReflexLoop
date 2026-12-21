'use strict';

// The teacher proposes an exact name, the learner proposes a current-screen
// point. Ground both proposals against the same full current inventory. Neither
// the option names nor the previous screen go to the reader as a hint.
const {isProxy,isPromise}=require('node:util/types');
const {isDeepStrictEqual}=require('node:util');
const {performance}=require('node:perf_hooks');
const valid=t=>typeof t==='string'&&t.length>0&&t.length<=256&&t.trim()===t&&
  !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(t);
function check(ok,status='invalid-inventory'){
  if(!ok)throw Object.assign(new Error(status),{status});
}
function record(value,names,status){
  check(value&&typeof value==='object'&&!isProxy(value)&&
    Object.getPrototypeOf(value)===Object.prototype,status);
  const d=Object.getOwnPropertyDescriptors(value);
  const keys=Reflect.ownKeys(d);
  check(keys.length===names.length&&names.every(k=>Object.hasOwn(d,k)&&d[k].enumerable&&
    Object.hasOwn(d[k],'value')),status);
  return Object.freeze(Object.fromEntries(names.map(k=>[k,d[k].value])));
}
function label(value){
  if(value&&typeof value==='object'&&!isProxy(value)&&Reflect.ownKeys(value).length===1){
    check(record(value,['op'],'invalid-name').op==='stop','invalid-name');
    return null;
  }
  const row=record(value,['op','text'],'invalid-name');
  check(row.op==='select'&&valid(row.text),'invalid-name');
  return row.text;
}
function inside(p,b){
  return p.x>=b.x&&p.x<b.x+b.width&&p.y>=b.y&&p.y<b.y+b.height;
}
function inventory(value,width,height,excluded){
  check(!isProxy(value)&&Array.isArray(value)&&Object.getPrototypeOf(value)===Array.prototype&&
    value.length>=2&&value.length<=128&&Reflect.ownKeys(value).length===value.length+1);
  const out=[],seen=new Set();
  for(let i=0;i<value.length;i++){
    const d=Object.getOwnPropertyDescriptor(value,i);
    check(d?.enumerable&&Object.hasOwn(d,'value'));
    const row=record(d.value,['text','x','y','width','height']);
    const {text,x,y,width:w,height:h}=row;
    check(valid(text)&&[x,y,w,h].every(Number.isSafeInteger)&&x>=0&&y>=0&&
      w>=2&&h>=2&&x+w<=width&&y+h<=height);
    // Canonicalization can only veto collisions, never make a near miss pass.
    const id=text.normalize('NFKC').replace(/\s+/gu,' ');
    check(!seen.has(id),'ambiguous-label');
    check(!out.some(p=>p.x<x+w&&p.y<y+h&&x<p.x+p.width&&y<p.y+p.height),'overlap');
    if(excluded)check(x+w<=excluded.x||y+h<=excluded.y||x>=excluded.x+excluded.width||
      y>=excluded.y+excluded.height,'overlap');
    out.push(row);seen.add(id);
  }
  return Object.freeze(out);
}
function createGrounding({readTargets,guard,signal,counts,excluded}){
  let status='not-requested',reads=0,elapsedMs=0;
  function fail(code){
    status=code;
    throw Object.assign(new Error('cue-targets-rejected'),{code:'cue-targets-rejected'});
  }
  function parse(value){
    let answer;
    try{answer=label(value);}catch{return fail('invalid-name');}
    if(answer===null)status='declined';
    return answer;
  }
  async function read(before,width,height){
    guard();
    const png=Buffer.alloc(before.png.length);
    png.set(before.png);
    const started=performance.now();
    status='reading';reads++;counts.targetReads++;
    try{
      let raw;
      try{
        const answer=readTargets(Object.freeze({png,width,height,version:before.version}),{signal});
        if(isPromise(answer)){
          check(Object.getPrototypeOf(answer)===Promise.prototype&&!Object.hasOwn(answer,'then')&&
            !Object.hasOwn(answer,'constructor'));
          raw=await answer;
        }else raw=answer;
      }catch{return fail('targets-unavailable');}
      guard();
      if(!png.equals(before.png))return fail('reader-modified-frame');
      try{return inventory(raw,width,height,excluded);}
      catch(e){return fail(['ambiguous-label','overlap'].includes(e.status)?e.status:'invalid-inventory');}
    }finally{elapsedMs+=performance.now()-started;}
  }
  async function prepare(before,width,height){
    const list=await read(before,width,height);
    guard();
    // The resolver owns the exact inventory used for lookup. The second
    // read must match it and still happens immediately before dispatch.
    return Object.freeze({rows:list,locate:proposal=>resolve(before,width,height,list,proposal)});
  }
  async function locate(before,width,height,proposal){
    return (await prepare(before,width,height)).locate(proposal);
  }
  function resolve(before,width,height,list,proposal){
    guard();
    const named=typeof proposal==='string';
    const target=list.find(b=>named?b.text===proposal:inside(proposal,b));
    if(!target)return fail(named?'unmatched-text':'point-not-authorized');
    const action=Object.freeze({op:'click',x:target.x+Math.floor(target.width/2),
      y:target.y+Math.floor(target.height/2)});
    status='proposed';
    return Object.freeze({target,action,async recheck(){
      const next=await read(before,width,height);
      guard();
      if(!isDeepStrictEqual(list,next))return fail('targets-changed');
      status='matched';
    }});
  }
  return Object.freeze({parse,locate,prepare,stats:()=>Object.freeze({status,reads,elapsedMs})});
}
module.exports={createGrounding};
