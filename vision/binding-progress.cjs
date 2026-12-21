'use strict';

// Private, opt-in, unfinished progress. Only opened inside an authenticated
// journal. Tags support equality within one collection period. They are not
// anonymous, and the key in the sealed record is not a separate trust boundary.
const {createHmac,randomBytes}=require('node:crypto');
const tag=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
const bool=v=>typeof v==='boolean';
const number=(n,lo,hi)=>Number.isSafeInteger(n)&&lo<=n&&n<=hi;
const array=(v,lo,hi)=>Array.isArray(v)&&number(v.length,lo,hi);
const unique=a=>new Set(a).size===a.length;
const check=ok=>{if(!ok)throw Error('invalid-binding-progress');};
function keys(v,names){
  check(v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===names.length&&
    names.every(k=>Object.hasOwn(v,k)));
}
function protect(key,type,value){
  return createHmac('sha256',key).update(type).update(':').update(value).digest('hex');
}

// Confirm that the partial candidate set could have come from a single
// first selection. No saved rule is considered executable on restore.
function restore(p,floor,threshold){
  keys(p,['format','key','policy','geometry','list','checks','known','outputs']);
  check(p.format===1&&tag(p.key));
  const {policy,geometry,list,checks,known,outputs}=p;
  check(array(known,1,Math.min(128,floor))&&unique(known)&&known.every(tag));
  check(array(outputs,1,known.length)&&unique(outputs)&&outputs.every(tag));
  keys(policy,['shape','labels','items']);
  const {shape,labels,items}=policy;
  check(tag(shape)&&array(items,2,64)&&array(labels,1,32));
  const names=items.map(n=>n.name);
  check(unique(names));
  for(const row of items){
    keys(row,['name','paint','varied']);
    check(tag(row.name)&&tag(row.paint)&&bool(row.varied));
  }
  for(const row of labels){
    keys(row,['name','paint','varied','linked']);
    check(tag(row.name)&&tag(row.paint)&&bool(row.varied)&&
      row.linked===names.includes(row.name)&&(!row.varied||row.linked));
  }
  let pairs;
  if(geometry!==null){
    keys(geometry,['schema','links']);
    const links=geometry.links;
    check(tag(geometry.schema)&&array(links,1,labels.length)&&unique(labels.map(n=>n.name)));
    check(links.every(e=>array(e,2,2)&&number(e[0],0,labels.length-1)&&labels[e[0]].linked&&tag(e[1])));
    check(links.length===labels.filter(n=>n.linked).length&&unique(links.map(e=>e[0]))&&unique(links.map(e=>e[1])));
    const fixed=new Set(labels.filter(n=>!n.linked).map(n=>n.name));
    const bytes=Buffer.from(p.key,'hex');
    try{check(links.every(e=>fixed.has(protect(bytes,'name',e[1]))));}
    finally{bytes.fill(0);}
    pairs={schema:geometry.schema,links:new Map(links)};
  }
  check(array(list,1,2+labels.length)&&number(checks,0,threshold));
  const types=new Set();
  let first;
  for(const candidate of list){
    let row,signature=candidate.kind;
    if(signature==='row'){
      keys(candidate,['kind','position']);
      row=candidate.position;
    }else if(signature==='literal'){
      keys(candidate,['kind','name']);
      check(outputs.length===1&&outputs[0]===candidate.name);
      row=names.indexOf(candidate.name);
    }else{
      keys(candidate,['kind','source','offset']);
      const {source,offset}=candidate;
      check(signature==='relative'&&number(source,0,labels.length-1)&&labels[source].linked&&
        number(offset,1-items.length,items.length-1));
      row=names.indexOf(labels[source].name)+offset;
      signature+='-'+source;
    }
    check(!types.has(signature)&&number(row,0,items.length-1));
    types.add(signature);
    first??=row;check(first===row);
  }
  check(outputs.includes(names[first])&&types.has('literal')===(outputs.length===1));
  if(checks)check(list.length===1&&known.length>=checks+2&&
    (types.has('literal')||outputs.length>checks));
  if(known.length===1){
    check(types.size===2+labels.filter(n=>n.linked).length&&!items.some(n=>n.varied)&&!labels.some(n=>n.varied));
  }
  // A complete binding must have been frozen before saving, not accepted
  // by loading an unfinished record already at the promotion threshold.
  if(checks===threshold&&pairs&&list[0].kind==='relative'&&list[0].offset===0)
    check(items.some(n=>!n.varied)||labels.some(n=>n.linked&&!n.varied));
  return {policy,geometry:pairs,list,checks,known,outputs};
}

function collection(saved,floor,threshold){
  const state=saved?restore(saved,floor,threshold):null;
  const key=saved?Buffer.from(saved.key,'hex'):randomBytes(32);
  const digest=(type,value)=>protect(key,type,value);
  const entry=n=>({name:digest('name',n.name),paint:digest('paint',n.paint)});
  return {
    state,
    // The selection program needs only equality, ordered indices and
    // offsets. Coordinates and pixels stay on the live input path.
    encode(v){
      return {labels:v.labels.map(entry),items:v.items.map(entry),
        anchors:v.anchors,usable:v.usable,shape:digest('shape',v.shape),token:digest('view',v.token)};
    },
    save({policy,geometry,list,checks,known,outputs}){
      if(!policy||!known.size||!list.length)return null;
      const record={format:1,key:key.toString('hex'),policy,
        geometry:geometry?{schema:geometry.schema,links:[...geometry.links]}:null,
        list,checks,known:[...known].sort(),outputs:[...outputs].sort()};
      return record;
    },
    dispose(){key.fill(0);}
  };
}
module.exports={collection};
