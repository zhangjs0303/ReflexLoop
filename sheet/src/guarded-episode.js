// One local action and goal per host. No browser / OS input authority.
// Require a new view at handoff, even for two identical-looking records.
(function (root, make) {
  'use strict';
  if (typeof module === 'object' && module.exports)
    module.exports = make(require('./episode-pattern.js'),require('./guard-memory.js'));
  else root.GuardedEpisode=make(root.EpisodePattern,root.GuardMemory);
})(globalThis,(patterns,guards)=>{
  'use strict';
  const freeze=Object.freeze;
  const hold=reason=>freeze({status:'hold',reason});
  function sameGrid(a,b) {
    return a.length===b.length && a.every((row,i)=>row.length===b[i].length &&
      row.every((val,j)=>val===b[i][j]));
  }
  // Views are ordinary host-generated data. Do not run methods from the view.
  function data(object,key) {
    const field=Object.getOwnPropertyDescriptor(object,key);
    if (!field || !Object.hasOwn(field,'value')) throw TypeError('Missing view data');
    return field.value;
  }
  function list(a,limit,read) {
    if (!Array.isArray(a)) throw TypeError('Expected an array');
    const n=data(a,'length');
    if (n<1||n>limit) throw TypeError('Out of bounds');
    return Array.from({length:n},(_,i)=>read(data(a,i)));
  }
  function create({scope,bank,keys,examples,rotations=false,reflections=false,ttlMs=1000,
                   now=()=>performance.now()}) {
    if (typeof scope!=='string'||!scope.trim()||typeof now!=='function'||
        !Number.isFinite(ttlMs)||ttlMs<=0||ttlMs>60000) throw TypeError('Bad scope or clock');
    const active=list(bank,64,v=>v);
    const names=list(keys,32,key=>key);
    const opts=freeze({scope,rotations,reflections});
    let policy=guards.prepare(names,examples),pending=null,epoch=0;
    function inspect(view) {
      if (data(view,'scope')!==scope) return hold('scope');
      const version=data(view,'revision');
      if (!Number.isSafeInteger(version)||version<0) return hold('revision');
      const facts=data(view,'facts'),vote=policy(facts);
      if (vote.strict!=='allow') return hold(vote.strict);
      const bits=names.map(k=>data(facts,k));
      const grid=list(data(view,'grid'),64,row=>list(row,64,v=>v));
      const choice=patterns.suggest(active,grid,opts);
      if (choice.status!=='candidate') return hold(choice.reason);
      return {version,bits,grid,choice};
    }
    function cancel() { ++epoch; pending=null; }
    function replace(examples) {
      cancel();
      policy=guards.prepare(names,examples);
    }
    function offer(view) {
      cancel();
      const serial=epoch;
      try {
        const time=now(), snap=inspect(view);
        if (snap.status==='hold') return snap;
        if (!Number.isFinite(time)||serial!==epoch) return hold('stale');
        const ticket=freeze(Object.create(null));
        pending={ticket,time,snap};
        return freeze({status:'ready',ticket});
      } catch { return hold('invalid'); }
    }
    function take(ticket,view) {
      const item=pending;
      if (!item || item.ticket!==ticket) return hold('stale');
      cancel(); // Consume even if the fresh observation vetoes the action.
      const serial=epoch;
      try {
        const live=inspect(view), time=now();
        if (live.status==='hold') return live;
        if (!Number.isFinite(time)||time<item.time||time-item.time>=ttlMs) return hold('expired');
        const prev=item.snap;
        if (epoch!==serial||prev.version!==live.version||
            !prev.bits.every((v,i)=>v===live.bits[i])||!sameGrid(prev.grid,live.grid))
          return hold('stale');
        return live.choice;
      } catch { return hold('invalid'); }
    }
    return freeze({offer,take,cancel,replace});
  }
  return freeze({create});
});
