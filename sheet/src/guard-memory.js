// Learn only the conditions for one fixed goal and one fixed proposed action.
// strict is the consensus over ALL consistent conjunctions. status shows what
// additionally assuming a minimal list of conditions would change. Neither
// field grants permission to send input to an external application.
(function (root, make) {
  'use strict';
  const api = make();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.GuardMemory = api;
})(globalThis, () => {
  'use strict';
  const freeze = Object.freeze;
  const empty = freeze([]);
  const invalid = state('invalid');
  const conflict = state('conflict');
  const untrained = state('untrained');
  function state(status, strict=status, required=empty, edges=empty, common=empty, witnesses=null) {
    return freeze({status, strict, required, edges, common, witnesses});
  }
  function demand(ok) { if (!ok) throw new TypeError('Invalid observation'); }
  function own(item, key) {
    const desc=Object.getOwnPropertyDescriptor(item,key);
    demand(desc && Object.hasOwn(desc,'value'));
    return desc.value;
  }
  function fields(obj,keys) {
    demand(obj && typeof obj==='object' && [Object.prototype,null].includes(Object.getPrototypeOf(obj)));
    demand(Reflect.ownKeys(obj).length===keys.length);
    return keys.map(key=>own(obj,key));
  }
  function list(xs,lo,hi) {
    demand(Array.isArray(xs));
    const n=own(xs,'length');
    demand(n>=lo && n<=hi && Reflect.ownKeys(xs).length===n+1);
    return Array.from({length:n},(_,i)=>own(xs,i));
  }
  function encode(keys,facts) {
    return fields(facts,keys).reduce((word,val,i)=>{
      demand(typeof val==='boolean');
      return val ? (word | (1<<i))>>>0 : word;
    },0);
  }
  const subset=(a,b)=>((a & b)>>>0)===a;
  function build(keyList,examples) {
    const keys=list(keyList,1,32);
    demand(new Set(keys).size===keys.length);
    for (const k of keys)
      demand(typeof k==='string' && k.length>0 && k.length<=80 && k.trim()===k &&
        !/[\x00-\x1f\x7f]/u.test(k) && !['__proto__','constructor','prototype'].includes(k));
    const positives=new Set(), negatives=new Set();
    for (const row of list(examples,0,512)) {
      const [facts,allow]=fields(row,['facts','allow']);
      demand(typeof allow==='boolean');
      (allow?positives:negatives).add(encode(keys,facts));
    }
    const width=2**keys.length;
    // A full assignment is itself a conjunction. With only vetoes an
    // explanation exists iff at least one assignment is still unseen.
    if (!positives.size) return {keys,stop:negatives.size===width ? conflict : untrained};
    const ref=positives.values().next().value;
    let common=width-1;
    for (const p of positives) common=(common & ~(ref ^ p))>>>0;
    if (!common) return {keys,stop:conflict};
    if (!negatives.size) return {keys,stop:untrained};
    // Bits surviving here denote signed facts with the sign fixed by ref.
    // Each veto must contradict at least one selected fact.
    const constraints=new Set();
    for (const n of negatives) {
      const edge=(common & (ref ^ n))>>>0;
      if (edge===0) return {keys,stop:conflict};
      constraints.add(edge);
    }
    // Numeric order is a topological order for proper subset on uint32.
    const minimal=[];
    let union=0;
    for (const e of [...constraints].sort((a,b)=>a-b)) {
      if (minimal.some(prev=>subset(prev,e))) continue;
      minimal.push(e);
      union=(union | e)>>>0;
    }
    const literals=word=>freeze(keys.flatMap((key,i)=>word & (1<<i)
      ? [freeze({key,value:!!(ref & (1<<i))})] : []));
    const required=literals(union),edges=freeze(minimal.map(literals)),all=literals(common);
    return {keys,decide(bits){
      const diff=(bits ^ ref)>>>0;
      const veto=minimal.some(edge=>subset(edge,diff));
      const classify=word=>veto?'veto':(word & diff)?'ask':'allow';
      const strict=classify(common), status=classify(union);
      if (strict!=='ask') return state(status,strict,required,edges,all);
      // Construct two concrete explanations that agree with every lesson but
      // disagree now. This work is needed only when handing back to a human.
      const lean=(mask,keep=0)=>{
        for (let i=keys.length-1;i>=0;i--) {
          const bit=1<<i;
          if (!(bit&mask) || (bit&keep)) continue;
          const rest=(mask&~bit)>>>0;
          if (minimal.every(e=>(rest&e)!==0)) mask=rest;
        }
        return literals(mask);
      };
      const violated=diff & (status==='ask'?union:common);
      const bit=(violated & -violated)>>>0;
      // Preserve one contradicted fact. Omit its peers on a minimal edge
      // whenever possible, making that fact necessary for this explanation.
      const edge=minimal.find(e=>e&bit) || 0;
      const opposite=((common & ~edge) | bit)>>>0;
      const witnesses=freeze({allow:lean((common & ~diff)>>>0),veto:lean(opposite,bit)});
      return state(status,strict,required,edges,all,witnesses);
    }};
  }
  // Compile once on feedback. The hot path reads one current observation
  // and evaluates only the compiled masks. No training rows are exported.
  function prepare(keys,examples) {
    let policy;
    try { policy=build(keys,examples); }
    catch { return freeze(()=>invalid); }
    return freeze(facts=>{
      try {
        const bits=encode(policy.keys,facts);
        return policy.stop || policy.decide(bits);
      } catch { return invalid; }
    });
  }
  function infer(keys,examples,facts) { return prepare(keys,examples)(facts); }
  return freeze({infer,prepare});
});
