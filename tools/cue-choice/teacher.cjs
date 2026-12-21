'use strict';
// Each adapter proposes a single point or label only. The caller owns both
// screenshot grants, checks identity and safety, and handles any later input.
const {isPromise,isProxy}=require('node:util/types');
const {rgbPlane,encodePlane}=require('./sdk.cjs');
const limit=8*1024*1024;
const stop=()=>({op:'stop'});
const plain=value=>value&&typeof value==='object'&&!isProxy(value)&&Object.getPrototypeOf(value)===Object.prototype;
const data=d=>d?.enumerable&&Object.hasOwn(d,'value');

function snapshot(frame){
  if(!plain(frame))return;
  const d=Object.getOwnPropertyDescriptors(frame);
  if(!['cue','png','goal','width','height'].every(k=>data(d[k])))return;
  const cue=d.cue.value,png=d.png.value,goal=d.goal.value,width=d.width.value,height=d.height.value;
  if(![cue,png].every(b=>!isProxy(b)&&Buffer.isBuffer(b)&&b.length>=45&&b.length<=limit)||
    typeof goal!=='string'||!goal.trim()||goal.length>1000||/[\u0000\p{Cs}]/u.test(goal)||
    ![width,height].every(n=>Number.isSafeInteger(n)&&n>0&&n<=8192)||width*height>limit)return;
  return {cue,png,goal,width,height};
}

function translate(reply,width,offset,height){
  if(!plain(reply))return stop();
  const d=Object.getOwnPropertyDescriptors(reply);
  if(Reflect.ownKeys(d).length!==3||!['op','x','y'].every(k=>data(d[k]))||d.op.value!=='click')return stop();
  const x=d.x.value,y=d.y.value;
  if(!Number.isSafeInteger(x)||!Number.isSafeInteger(y)||x<0||x>=width||y<offset||y>=height)return stop();
  return {op:'click',x,y:y-offset};
}

function exactLabel(reply){
  if(!plain(reply))return stop();
  const d=Object.getOwnPropertyDescriptors(reply);
  if(Reflect.ownKeys(d).length!==2||!data(d.op)||!data(d.text)||d.op.value!=='select')return stop();
  const text=d.text.value;
  if(typeof text!=='string'||!text.length||text.length>256||/^\s|\s$|[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(text))
    return stop();
  // The caller must still match this exact label to one authorized current row.
  return {op:'select',text};
}

function teacher(vision,byLabel){
  return async function decide(frame,options={}){
    try{
      if(!plain(options))return stop();
      const prop=Object.getOwnPropertyDescriptor(options,'signal');
      if(prop&&!data(prop))return stop();
      const signal=prop?.value;
      if(signal!==undefined&&(!(signal instanceof AbortSignal)||signal.aborted))return stop();
      const input=snapshot(frame);
      if(!input)return stop();
      const {cue,png,goal,width,height}=input;
      const past=Buffer.from(cue),current=Buffer.from(png);
      const top=rgbPlane(past),bottom=rgbPlane(current),offset=top.height,full=offset+height;
      if(top.width!==width||bottom.width!==width||bottom.height!==height||full>8192||width*full>limit)
        return stop();
      const instruction=byLabel?
        'The top '+offset+' rows show the previous screen, read-only evidence. '+
        'Only the bottom '+height+' rows show the current screen. '+
        'Select one visible enabled option on the current screen by its exact full label, preserving case, spacing and punctuation. ':
        'The top (y=0..'+(offset-1)+') is the previous screen, read-only evidence. '+
        'Only the bottom (y='+offset+'..'+(full-1)+') is the current screen. '+
        'Return integer coordinates in the full image from its top left, including the top screen in y. ';
      const task='The attached image stacks two unscaled screenshots vertically. '+instruction+
        'Stop if uncertain. '+goal;
      if(task.length>1000)return stop();
      // Re-encode just the RGB planes. Use a private backing store even for
      // tiny images so no adjacent bytes from a shared Buffer pool can leak.
      const stacked=encodePlane({width,height:full,pixels:Buffer.concat([top.pixels,bottom.pixels])}).png;
      if(stacked.length>limit)return stop();
      const clean=Buffer.alloc(stacked.length);
      stacked.copy(clean);
      signal?.throwIfAborted();
      const result=vision.decide({png:clean,width,height:full,goal:task},{signal});
      const reply=isPromise(result)?await result:result;
      signal?.throwIfAborted();
      const latest=snapshot(frame);
      if(!latest||latest.cue!==cue||latest.png!==png||latest.width!==width||latest.height!==height||
        latest.goal!==goal||!past.equals(cue)||!current.equals(png)||!clean.equals(stacked))return stop();
      return byLabel?exactLabel(reply):translate(reply,width,offset,full);
    }catch{return stop();}
  };
}
function pairTeacher(vision){return teacher(vision,false);}
function pairTargetTeacher(vision){return teacher(vision,true);}
module.exports={pairTeacher,pairTargetTeacher};
