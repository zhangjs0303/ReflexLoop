'use strict';

// Finite version space for fixed, reversible controls. Never infer the
// relevant field by frequency. For *every* surviving subset, an unseen
// tuple permits multiple completions and therefore vetoes a local click.
// This source also runs directly in the offline inspector.
function projections(rows,dimensions,arity){
  const tables=[];
  function add(i,j){
    const key=v=>j===undefined?v[i]:v[i]+','+v[j],values=new Map();
    for(const {vector,outcome} of rows){
      const k=key(vector);
      if(values.has(k)&&values.get(k)!==outcome)return;
      values.set(k,outcome);
    }
    tables.push({fields:j===undefined?[i]:[i,j],read:v=>values.get(key(v))});
  }
  for(let i=0;i<dimensions;i++){
    add(i);
    if(arity===2)for(let j=i+1;j<dimensions;j++)add(i,j);
  }
  return tables;
}
function resolve(tables,vector){
  const answers=new Set();
  let unknown=0;
  for(const table of tables){
    const result=table.read(vector);
    if(result===undefined)unknown++;
    else answers.add(result);
  }
  const miss=!tables.length?'no-explanation':answers.size>1?'divided-vote':
    unknown?'unseen-tuple':undefined;
  return {unknown,votes:answers.size,miss,answer:miss?undefined:answers.values().next().value};
}
const equal=(a,b)=>{
  if(a.length!==b.length)return false;
  for(let i=0;i<a.length;i++)if(a[i]!==b[i])return false;
  return true;
};
const inside=(r,x,y)=>r.x<=x&&x<r.x+r.width&&r.y<=y&&y<r.y+r.height;
const intersects=(a,b)=>a.x<b.x+b.width&&b.x<a.x+a.width&&a.y<b.y+b.height&&b.y<a.y+a.height;
const sameBox=(a,b)=>a.x===b.x&&a.y===b.y&&a.width===b.width&&a.height===b.height;

// Every departure from the reference frame becomes a (pixel, RGB) pair.
// A patch symbol includes all these pairs in raster order. Even a change
// inside an old region, including a formerly constant pixel, can be novel.
function difference(base,frame){
  if(frame.width!==base.width||frame.height!==base.height)return null;
  const p=base.pixels,q=frame.pixels,limit=Math.min(262144,Math.floor(p.length/9));
  let data=new Uint32Array(Math.min(512,2*limit)),k=0;
  for(let j=0;j<p.length;j+=3){
    if(p[j]===q[j]&&p[j+1]===q[j+1]&&p[j+2]===q[j+2])continue;
    if(k===data.length){
      if(k>=2*limit)return null;
      const next=new Uint32Array(Math.min(2*limit,2*k));
      next.set(data);data=next;
    }
    data[k++]=j/3;
    data[k++]=(q[j]<<16)|(q[j+1]<<8)|q[j+2];
  }
  return data.slice(0,k);
}

// Group nearby changes on an 8-pixel lattice. The lattice fixes adjacency,
// never which pixels are ignored. Unobserved combinations within a region
// remain unknown even if every individual pixel color has occurred.
function regions(base,rows){
  const {width:w,height:h}=base,n=Math.ceil(w/8),m=Math.ceil(h/8);
  const cell=i=>Math.floor(i/w/8)*n+Math.floor((i%w)/8);
  const grid=new Uint8Array(n*m),boxes=[];
  for(const {delta} of rows)for(let j=0;j<delta.length;j+=2)grid[cell(delta[j])]=255;
  const stack=[];
  for(let s=0;s<grid.length;s++){
    if(grid[s]!==255)continue;
    if(boxes.length===12)return null;
    const id=boxes.push({x:w,y:h,right:-1,bottom:-1});
    grid[s]=id;stack.push(s);
    while(stack.length){
      const i=stack.pop(),x=i%n,y=(i-x)/n;
      for(let v=Math.max(0,y-1);v<=Math.min(y+1,m-1);v++)
        for(let u=Math.max(0,x-1);u<=Math.min(x+1,n-1);u++){
          const a=v*n+u;
          if(grid[a]===255){grid[a]=id;stack.push(a);}
        }
    }
  }
  const field=i=>grid[cell(i)]-1;
  for(const {delta} of rows)for(let j=0;j<delta.length;j+=2){
    const i=delta[j],x=i%w,y=(i-x)/w,r=boxes[field(i)];
    r.x=Math.min(r.x,x);r.y=Math.min(r.y,y);
    r.right=Math.max(r.right,x);r.bottom=Math.max(r.bottom,y);
  }
  const bounds=boxes.map(({x,y,right,bottom})=>({x,y,width:right-x+1,height:bottom-y+1}));
  if(bounds.some((r,i)=>r.width*r.height<4||bounds.slice(i+1).some(s=>intersects(r,s))))return null;
  const books=bounds.map(()=>[]);
  function encode(delta,learn){
    const sizes=new Uint32Array(bounds.length);
    for(let i=0;i<delta.length;i+=2){
      const f=field(delta[i]);
      if(f<0)return null;
      sizes[f]+=2;
    }
    const patches=Array.from(sizes,k=>new Uint32Array(k));
    for(let i=delta.length-2;i>=0;i-=2){
      const f=field(delta[i]),slot=(sizes[f]-=2);
      patches[f][slot]=delta[i];patches[f][slot+1]=delta[i+1];
    }
    const vector=[];
    for(let k=0;k<patches.length;k++){
      const book=books[k],patch=patches[k];
      let id=book.findIndex(other=>equal(patch,other));
      if(id<0){
        if(!learn||book.length===16)return null;
        id=book.push(patch)-1;
      }
      vector.push(id);
    }
    return vector;
  }
  return {bounds,encode};
}

function createFactorMemory({arity,limit,compileBound,shadowMatches,enabled,motion,checkRepeats=false,adapt=false}){
  const rows=[],actions=[];
  let base,layout,bound,tables=[],revocations=0,suspended=false,held=0,repairs=0;
  const bounded=limit!==undefined;
  const candidates=()=>bounded?(bound?.candidates??0):tables.length;
  const trained=h=>!!h&&!suspended&&h.support>=shadowMatches;
  const available=h=>enabled&&trained(h);
  // A different ledger for independently rechecked *known* views. These
  // credits never permit extrapolation to an unobserved combination.
  const repeatReady=h=>!!(checkRepeats&&enabled&&!suspended&&h?.checked?.size>=shadowMatches);
  function resetChecks(){
    for(const h of actions){h.support=0;h.checked?.clear();}
  }
  function clear(){
    revocations+=actions.filter(trained).length;
    rows.length=actions.length=held=0;
    base=layout=bound=undefined;tables=[];suspended=false;
  }
  function suspend(){clear();suspended=true;}
  function counts(){
    return {regions:layout?.bounds.length??0,candidates:candidates(),
      ...(bounded?{minimumFields:bound?.minimum??null,repairs}:{}),
      examples:rows.length,storedHabits:actions.length,readyHabits:actions.filter(available).length,
      ...(checkRepeats?{repeatHabits:actions.filter(repeatReady).length}:{}),
      suspended};
  }
  function stats(){
    return {...counts(),revocations,promoted:actions.some(available),
      ...(bounded?{factorLimit:limit}:{factorArity:arity}),
      phase:suspended?'suspended':actions.some(trained)?'trained':candidates()?'shadow':
        rows.length?'collecting':'empty',
      habits:actions.map(({id,support,sinceAudit})=>({id,shadowMatches:support,sinceAudit,
        promoted:available(actions[id-1])}))};
  }
  function lookup(frame,out){
    out.unseenRules=0;out.votes=0;
    if(bounded){
      out.repaired=false;out.previousMinimum=bound?.minimum??null;
      out.alternativeOrder=null;
    }
    if(suspended)return {miss:'suspended'};
    if(!base||!candidates())return {miss:'collecting'};
    const delta=difference(base,frame),vector=delta&&layout.encode(delta,false);
    if(!vector)return {miss:'unseen-pixels'};
    const result=bounded?bound.query(vector):resolve(tables,vector);
    if(bounded)out.alternativeOrder=result.alternativeOrder;
    out.unseenRules=result.unknown;out.votes=result.votes;
    out.knownCombination=rows.some(row=>equal(row.vector,vector));
    if(result.miss)return {miss:result.miss};
    const habit=actions[result.answer];
    if(!habit||!equal(motion.cut(frame,habit.rect),habit.off))return {miss:'changed-control'};
    out.habit=habit.id;
    return {habit,guess:{action:{...habit.action},r:habit.rect}};
  }
  // A match requires the exact changed rectangle, its full resulting patch,
  // and a click inside the same rectangle. Nothing elsewhere may change.
  function confirms(h,before,action,after){
    const r=motion.extent(before,after);
    return !!h&&!!r&&sameBox(h.rect,r)&&inside(r,action.x,action.y)&&
      equal(motion.cut(before,r),h.off)&&equal(motion.cut(after,r),h.on);
  }
  function compile(ready){
    if(bounded)bound=ready?compileBound(rows,layout.bounds.length,limit):undefined;
    else tables=ready?projections(rows,layout.bounds.length,arity):[];
    return !ready||candidates()>0;
  }
  function rebuild(){
    layout=regions(base,rows);
    if(!layout||layout.bounds.some(b=>actions.some(h=>intersects(h.rect,b))))return false;
    for(const row of rows){
      row.vector=layout.encode(row.delta,true);
      if(!row.vector)return false;
    }
    const ready=actions.length>=2&&actions.every(h=>rows.filter(r=>r.outcome===h.id-1).length>=2);
    return compile(ready);
  }
  function observe(before,after,action,habit,guess,out){
    if(suspended)return;
    const r=motion.extent(before,after);
    if(!r||r.width<3||r.height<3||r.width*r.height>Math.min(262144,before.width*before.height/4)||
       !inside(r,action.x,action.y))return suspend();
    base??=before;
    const delta=difference(base,before);
    if(!delta)return suspend();
    let h=actions.find(a=>sameBox(a.rect,r));
    const newAction=!h;
    if(!h){
      if(actions.length>=8||actions.some(a=>intersects(a.rect,r)))return suspend();
      const off=motion.cut(before,r),on=motion.cut(after,r);
      h={id:actions.length+1,rect:r,action:{...action},off,on,support:0,sinceAudit:0};
      actions.push(h);
    }
    if(!confirms(h,before,action,after)||(!adapt&&habit&&habit!==h)){
      out.counterexample=true;
      return suspend();
    }
    if(adapt&&habit&&habit!==h)out.counterexample=true;
    h.sinceAudit=0;
    const previous=rows.find(row=>equal(row.delta,delta));
    if(previous){
      if(previous.outcome!==h.id-1){out.counterexample=true;return suspend();}
      if(checkRepeats&&habit===h&&guess){
        h.checked??=new Set();
        if(!h.checked.has(previous)){
          h.checked.add(previous);
          out.repeatAccepted=true;
        }
      }
      return h;
    }
    // Positive prediction must predate the answer; a new input pattern
    // can be learned, but is never retroactively counted as a shadow hit.
    if(rows.length>=64||held+delta.byteLength>32*1024*1024)return suspend();
    held+=delta.byteLength;
    const stable=!newAction&&layout&&layout.encode(delta,false);
    if(!stable){
      revocations+=actions.filter(trained).length;
      resetChecks();
    }
    const row={delta,outcome:h.id-1};
    rows.push(row);
    if(stable&&candidates()){
      // A new combination of known symbols never requires re-segmenting.
      row.vector=stable;
      const previousMinimum=bound?.minimum,oldRules=bound?.signature;
      if(!compile(true)){out.counterexample=true;return suspend();}
      if(bounded&&(bound.minimum>previousMinimum||(adapt&&oldRules!==bound.signature))){
        // The independent action has eliminated every simplest explanation.
        // Keep the new counterexample and the original observations, but
        // never credit them as fresh checks of the more complex rule.
        out.repaired=true;repairs++;
        revocations+=actions.filter(trained).length;
        resetChecks();
        for(const a of actions)a.sinceAudit=0;
        return h;
      }
    }else if(!rebuild())return suspend();
    if(habit===h&&guess&&stable&&!trained(h)){
      h.support++;
      out.shadowAccepted=true;
    }
    out.habit=h.id;
    return h;
  }
  function local(h){h.sinceAudit++;}
  // Offline inspector only. Never pass these predictions to a slow agent.
  function explain(frame){
    const d=frame&&layout&&difference(base,frame);
    const vector=d&&layout.encode(d,false);
    return {bounds:layout?.bounds.map(r=>({...r}))??[],
      ...(bounded&&vector&&bound?{decision:bound.query(vector)}:{}),
      hypotheses:tables.map(t=>[...t.fields]),
      outcomes:vector?tables.map(t=>t.read(vector)):null};
  }
  return {lookup,observe,trained,available,repeatReady,local,clear,counts,stats,confirms,explain,veto:suspend};
}
if(typeof module==='object'&&module.exports)module.exports={createFactorMemory,projections,resolve,regions,difference};
