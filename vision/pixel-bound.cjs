'use strict';

// Exact consistency for categorical inputs and at most eight different
// motor outcomes. No function class is fitted outside the declared bound.
// Bit j denotes screen region j. A mask S fails iff it is a subset of an
// agreement mask of some pair with distinct verified outcomes.
function compileBound(rows,dimensions,limit,frontierOnly=false){
  const valid=(n,lo,hi)=>Number.isSafeInteger(n)&&n>=lo&&n<=hi;
  const vectorOK=v=>Array.isArray(v)&&v.length===dimensions&&
    Array.from(v).every(n=>valid(n,0,15));
  if(!valid(dimensions,0,12)||!valid(limit,1,12)||!Array.isArray(rows)||rows.length>64)
    throw Error('bad-evidence');
  const data=Array.from(rows,r=>{
    if(!r||!vectorOK(r.vector)||!valid(r.outcome,0,7))throw Error('bad-evidence');
    return {v:r.vector.slice(),y:r.outcome};
  });
  const size=1<<dimensions;
  const matches=(a,b)=>{
    let mask=0;
    for(let j=0;j<dimensions;j++)if(a[j]===b[j])mask|=1<<j;
    return mask;
  };
  // After the last pass, each slot contains the OR over all supersets.
  function down(bits){
    for(let step=1;step<size;step*=2)
      for(let a=0;a<size;a+=2*step)
        for(let b=a;b<a+step;b++)bits[b]|=bits[b+step];
  }
  const invalid=new Uint8Array(size);
  for(let i=0;i<data.length;i++)for(let j=0;j<i;j++)
    if(data[i].y!==data[j].y)invalid[matches(data[i].v,data[j].v)]=1;
  down(invalid);
  const order=new Uint8Array(size),masks=Array.from({length:dimensions+1},()=>[]);
  let minimum=null,candidates=0;
  for(let m=0;m<size;m++){
    if(m)order[m]=order[m&(m-1)]+1;
    if(invalid[m])continue;
    const n=order[m];
    masks[n].push(m);
    if(minimum===null||n<minimum)minimum=n;
    if(n<=limit)candidates++;
  }
  // A valid projection is inclusion-minimal iff removing each one of
  // its fields gives an invalid projection. Validity is upward closed.
  if(frontierOnly){
    const minimal=masks.flat().filter(m=>{
      for(let b=m;b;b&=b-1)if(!invalid[m^(b&-b)])return false;
      return true;
    });
    return {data,minimum,minimal,order,matches};
  }
  function fields(mask){
    const out=[];
    for(let j=0;j<dimensions;j++)if(mask&(1<<j))out.push(j);
    return out;
  }
  const single=bits=>bits!==0&&(bits&(bits-1))===0;
  const label=bits=>single(bits)?31-Math.clz32(bits):undefined;
  function query(vector){
    if(!vectorOK(vector))throw Error('bad-vector');
    const support=new Uint8Array(size);
    for(const {v,y} of data)support[matches(v,vector)]|=1<<y;
    down(support);
    let answer,alternativeOrder=null,unknown=0,votes=0,seen=0,unfilled=0,
      nCandidates=0,conflictFields=null,firstFields=null;
    const profile=[];
    for(let n=0;n<masks.length;n++){
      for(const mask of masks[n]){
        nCandidates++;
        const value=support[mask];
        // With no matching row, at least two completions of the table
        // are possible, even when all other tables have the same answer.
        if(!value)unfilled++;
        if(firstFields===null&&value)firstFields=fields(mask);
        seen|=value;
        if(alternativeOrder===null&&(unfilled||!single(seen))){
          alternativeOrder=n;
          conflictFields=fields(mask);
        }
      }
      const predicted=unfilled?undefined:label(seen);
      profile.push({order:n,candidates:nCandidates,unknown:unfilled,answer:predicted});
      if(n<=limit){unknown=unfilled;votes=seen;answer=predicted;}
    }
    let count=0;
    for(let v=votes;v;v&=v-1)count++;
    const miss=!candidates?'no-explanation':count>1?'divided-vote':unknown?'unseen-tuple':undefined;
    return {answer,alternativeOrder,unknown,votes:count,miss,profile,firstFields,conflictFields};
  }
  return {minimum,candidates,query};
}
if(typeof module==='object'&&module.exports)module.exports={compileBound};
