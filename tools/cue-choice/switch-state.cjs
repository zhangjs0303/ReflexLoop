'use strict';
// This boundary sends a single cleaned image and a label. The goal state,
// proposed point, inventory, opposite image and earlier answers stay local.
const {isDeepStrictEqual}=require('node:util');
const {isProxy}=require('node:util/types');
const {discoverSwitches,sideOf}=require('./switch-geometry.cjs');
const {snapshot}=require('./switch-map.cjs');
const {effect}=require('./switch-pixels.cjs');
const need=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
function stateOf(result,text){
  const code='invalid-state-observation';
  need(result&&!isProxy(result)&&Object.getPrototypeOf(result)===Object.prototype,code);
  const fields=Object.getOwnPropertyDescriptors(result),keys=Reflect.ownKeys(fields);
  const clean=k=>fields[k]?.enumerable&&Object.hasOwn(fields[k],'value');
  if(keys.length===1&&clean('op')&&fields.op.value==='stop')throw Object.assign(Error('teacher-declined'),{code:'teacher-declined'});
  need(keys.length===3&&['op','text','on'].every(clean)&&fields.op.value==='observed'&&
    fields.text.value===text&&typeof fields.on.value==='boolean',code);
  return fields.on.value;
}
const apart=(a,b)=>a.x+a.width<=b.x||b.x+b.width<=a.x||a.y+a.height<=b.y||b.y+b.height<=a.y;
async function locate({shot,text,recognize,guard,signal,decoration}){
  const png=Buffer.from(shot.clean);
  guard();
  const scan=await recognize(png,{signal});
  guard();
  need(png.equals(shot.clean),'switch-frame-changed');
  const rows=discoverSwitches(png,scan);
  need(!decoration||[...scan.lines,...rows].every(r=>apart(r,decoration)),'switch-decoration-overlap');
  const target=rows.find(row=>row.text===text);
  need(target,'switch-label-absent');
  return {rows,target};
}
function singleChange(before,after,first,next){
  need(isDeepStrictEqual(first.rows,next.rows),'switch-panel-changed');
  const {target}=first;
  const start=sideOf(target),end=sideOf(next.target);
  need(start&&end&&start!==end,'switch-thumb-unchanged');
  const box=effect(snapshot(before.clean),snapshot(after.clean));
  need(box.x>=target.x&&box.y>=target.y&&box.x+box.width<=target.x+target.width&&
    box.y+box.height<=target.y+target.height,'switch-wrong-effect');
}
module.exports={stateOf,locate,singleChange};
