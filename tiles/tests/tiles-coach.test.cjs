'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createCoach}=require('../examples/teach/tiles-coach.cjs');
const {createMemory}=require('../src/tile-memory.cjs');
const end={d:[-1,0],p:[0,-1],q:[0,-2]},middle={d:[1,0],p:[0,-1],q:[0,1]};
const move=[1,3,2,3];
function rig(t,saveJournal){
  const dir=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'tiles-coach-'));
  const file=path.join(dir,'test.json');
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const ready={png:Buffer.from('not sent'),view:{geometry:{n:3},colors:[1,4,9,9,9,8,1,4,6]}};
  const other={...ready,view:{geometry:{n:3},colors:[1,2,3,4,5,6,7,8,9]}};
  const r={plays:0,asks:0,sample:ready,result:{ok:true,learned:[end],cleared:3},other,ready,file};
  const c=createCoach({file,saveJournal,seed:()=>1,emit:s=>{r.s=s;return r.onEmit?.(s)},present:async()=>{},
    decideOne:async(png,skills,signal)=>{r.asks++;if(r.error)throw Error();return r.decide?.(png,skills,signal)??r.answer??move},
    openSurface:async()=>({observe:async()=>({...r.sample}),play:async(obs,action,signal,capture)=>{
      assert.deepEqual(action,move);
      if(r.first)capture?.(r.first);
      r.plays++;if(r.after)await r.after();return r.result;
    },close:async()=>{}})});
  t.after(()=>c.close());
  r.cmd=(kind,args={})=>c.command({kind,revision:c.state().revision,...args});r.c=c;
  return r;
}

test('assist starts cold, reuses a fresh observation and pauses at the next miss',async t=>{
  let saved;
  const r=rig(t,async rows=>{saved=rows;return 'first.html'});
  await r.c.start();
  assert(!await r.cmd('assist',{budget:2}));
  assert.equal(r.asks,0);
  r.after=()=>{if(r.plays===2)r.sample=r.other};
  await r.cmd('assist');assert.equal(r.s.notice,'assistMiss');
  assert.equal(r.asks,1);assert.equal(r.plays,2);
  assert.deepEqual(r.s.uses,[1]);
  assert.deepEqual(r.s.assist,{ok:2,local:1,asked:1});
  await r.cmd('export');
  assert.deepEqual(saved.map(x=>[x.source,x.status,x.trace.checked,x.trace.hit]),[
    ['model','ok',0,null],['local','ok',1,1],['local','miss',1,null]]);
  assert(saved.every(x=>x.trace.mode==='assist'));
  await r.cmd('one');assert.equal(r.asks,1);
});

test('a late miss uses the latest image once, frozen layouts do not learn, a failed exchange stops',async t=>{
  const r=rig(t);await r.c.start();
  await r.cmd('board',{board:'B'});
  assert(!await r.cmd('assist'));assert.equal(r.asks,0);
  await r.cmd('board',{board:'A'});await r.cmd('manual',{action:move});
  await r.cmd('board',{board:'C'});
  r.other.png=Buffer.from('new screenshot');
  r.after=()=>{r.sample=r.other};
  r.result={ok:true,cleared:3,learned:[middle]};
  let observed;
  r.decide=(png,skills)=>{observed=[png.toString(),skills];return move};
  await r.cmd('assist');
  assert.deepEqual(observed,['new screenshot',[end]]);
  assert.equal(r.asks,1);assert.equal(r.s.notice,'assistMiss');
  assert.deepEqual(r.s.patterns,[end]);assert.deepEqual(r.s.uses,[1]);
  assert.deepEqual(r.s.assist,{ok:2,local:1,asked:1});
  r.result.ok=false;r.sample=r.ready;await r.cmd('board',{board:'A'});
  await r.cmd('assist');assert.equal(r.s.notice,'failed');
  assert.equal(r.asks,1);assert.equal(r.s.assist.asked,0);
  assert.deepEqual(r.s.uses,[0]);
});

test('cancel before dispatch counts no call, cancel during dispatch drops a late answer',async t=>{
  const r=rig(t);await r.c.start();
  r.onEmit=s=>{
    if(s.phase==='model'&&s.notice!=='stopping')return r.c.command({kind:'stop'});
  };
  await r.cmd('assist');assert.equal(r.asks,0);assert.equal(r.s.metrics.asked,0);
  r.onEmit=null;
  let resolve;
  r.decide=()=>new Promise(done=>{resolve=done});
  const pending=r.cmd('assist');
  await new Promise(done=>setImmediate(done));
  assert.equal(r.asks,1);assert(!await r.cmd('assist'));
  await r.c.command({kind:'stop'});resolve(move);await pending;
  assert.equal(r.plays,0);assert.deepEqual(r.s.patterns,[]);assert.equal(r.s.notice,'stopped');
});

test('a fully familiar board completes ten without spending the one-shot model grant',async t=>{
  const r=rig(t);await r.c.start();await r.cmd('manual',{action:move});
  await r.cmd('assist');
  assert.equal(r.s.notice,'assistDone');assert.equal(r.asks,0);
  assert.deepEqual(r.s.assist,{ok:10,local:10,asked:0});
  assert.deepEqual(r.s.uses,[10]);
});

test('replay retains failed, missed, rejected and unconfirmed attempts in order across boards',async t=>{
  let data,accept=false;
  const r=rig(t,async rows=>{if(!accept)throw Error('private error');data=rows;return 'replay.html'});
  await r.c.start();
  assert.equal(await r.cmd('export'),false);
  r.error=true;await r.cmd('model');
  r.error=false;r.answer=[1,2,1,2];await r.cmd('model');
  r.result={ok:false,cleared:0,learned:[]};await r.cmd('manual',{action:move});
  r.result={ok:true,cleared:3,learned:[end]};r.first=Buffer.from('visible holes');
  r.sample=r.other;await r.cmd('manual',{action:move});
  await r.cmd('one');r.sample=r.ready;
  await r.cmd('board',{board:'C'});r.after=async()=>{throw Error('lost feedback')};
  await r.cmd('one');assert.equal(r.s.notice,'reset');
  assert.equal(r.s.replay.size,6);
  assert(!JSON.stringify(r.s).includes('visible holes'));
  assert.equal(await r.cmd('export',{path:'/ignored'}),false);
  await r.cmd('export');assert.equal(data,undefined);assert(r.s.replay.error);
  assert.equal(r.s.replay.size,6);assert.equal(r.s.replay.saved,0);
  accept=true;await r.cmd('export');assert.equal(r.s.replay.saved,6);
  assert.deepEqual(data.map(v=>v.status),['unavailable','invalid','failed','ok','miss','unknown']);
  assert.deepEqual(data.map(v=>v.round),[1,1,1,1,1,2]);
  assert.equal(data[5].board,'C');assert.equal(data[5].after,null);
  assert.equal(data[3].first.toString(),'visible holes');
  assert.equal(data[3].added,1);assert.equal(data[4].known,1);
  assert.equal(data[2].first,null);assert.equal(data[0].action,null);
  assert.equal(data[1].action,null);
  assert(data.every(v=>Number.isSafeInteger(v.elapsedMs)&&v.elapsedMs>=0));
  await r.cmd('discard');assert.equal(r.s.replay.size,0);
  assert.equal(r.s.patterns.length,1);
});

test('capacity pauses before a new attempt, without evicting the first lesson or calling a model',async t=>{
  const exported=[];
  const r=rig(t,async rows=>{exported.push(rows);return 'journal.html'});
  await r.c.start();await r.cmd('model');
  for(let i=0;i<6;i++)await r.cmd('run');
  assert.equal(r.s.notice,'full');assert.equal(r.s.replay.size,60);
  await r.cmd('model');assert.equal(r.asks,1);assert.equal(r.plays,60);
  await r.cmd('export');assert.equal(exported[0].length,60);
  assert.equal(exported[0][0].source,'model');
  assert(exported[0].slice(1).every(row=>row.source==='local'));
  await r.cmd('discard');await r.cmd('one');assert.equal(r.plays,61);
  assert.equal(r.s.replay.size,1);assert.equal(r.s.replay.saved,0);
});

test('an unreadable opening is checked again without a redeal, play or model call',async t=>{
  const observations=[],starts=[],closed=[],shown=[];
  let asks=0,plays=0;
  const coach=createCoach({seed:()=>11,emit:()=>{},present:png=>shown.push(png.toString()),
    decideOne:()=>{asks++},openSurface:async({variant})=>{
      starts.push(variant);
      return {observe:async()=>{
        observations.push(variant);
        if(variant==='C'||observations.length===1)throw Error('no frame');
        return {png:Buffer.from(variant),view:{geometry:{n:7}}};
      },play:()=>{plays++},close:async()=>closed.push(variant)};
    }});
  t.after(()=>coach.close());
  assert(await coach.start());
  assert(!await coach.command({revision:coach.state().revision,kind:'board',board:'C'}));
  assert.equal(coach.state().board,'A');
  assert.equal(coach.state().notice,'boardError');
  assert.deepEqual(observations,['A','A','C','C']);
  assert.deepEqual(starts,['A','C']);assert.deepEqual(closed,['C']);
  assert.deepEqual(shown,['A']);assert.equal(asks,0);assert.equal(plays,0);
});

test('there are 16 geometries before rotations/reflections, three orbits after',()=>{
  const vecs=[];
  for(let i=-2;i<=2;i++)for(let j=-2;j<=2;j++)if(i||j)vecs.push([i,j]);
  // Build all straight adjacent three-cell intervals containing the origin
  // independently from the storage validator, and count the possible donors.
  const allowed=new Set();
  for(const [a,b] of [[1,0],[0,1]])for(const start of [-2,-1,0]){
    const pair=[start,start+1,start+2].filter(Boolean).map(k=>[k*a||0,k*b||0]);
    for(const d of [[1,0],[-1,0],[0,1],[0,-1]]){
      if(pair.some(point=>point.join()===d.join()))continue;
      for(const [p,q] of [pair,pair.slice().reverse()])allowed.add(JSON.stringify({d,p,q}));
    }
  }
  assert.equal(allowed.size,32);
  const mem=createMemory();
  for(const d of [[1,0],[-1,0],[0,1],[0,-1]])for(const p of vecs)for(const q of vecs){
    const value={d,p,q};
    if(!allowed.has(JSON.stringify(value)))assert.throws(()=>mem.learn([value]));
  }
  const groups=new Set();
  for(const item of allowed){
    const {d,p,q}=JSON.parse(item);
    const variants=[];
    for(const mirror of [1,-1])for(const turns of [0,1,2,3]){
      const apply=([x,y])=>{
        y*=mirror;
        for(let i=0;i<turns;i++)[x,y]=[-y,x];
        return [x||0,y||0];
      };
      variants.push(JSON.stringify([apply(d),...[apply(p),apply(q)].sort()]));
    }
    const key=variants.sort()[0];
    const added=mem.learn([{d,p,q}]);
    assert.equal(added,Number(!groups.has(key)));groups.add(key);
  }
  assert.equal(groups.size,3);assert.equal(mem.patterns().length,3);
});

test('empty, missed or unsuccessful lookups cannot invoke a model or teach themselves',async t=>{
  const r=rig(t);await r.c.start();
  await r.cmd('run');assert.equal(r.s.notice,'empty');
  r.result={ok:false,cleared:0,learned:[end]};
  await r.cmd('manual',{action:move});assert.equal(r.s.notice,'failed');
  assert.deepEqual(r.s.patterns,[]);
  r.result={ok:true,learned:[end],cleared:3};r.sample=r.other;
  await r.cmd('manual',{action:move});
  assert.equal(r.s.notice,'learned');
  await r.cmd('run');assert.equal(r.s.notice,'miss');
  assert.equal(r.asks,0);assert.equal(r.plays,2);
});

test('repeat caps at ten, new evidence from local actions and frozen layouts is ignored',async t=>{
  const r=rig(t);await r.c.start();await r.cmd('model');
  r.result={ok:true,learned:[middle],cleared:3};
  await r.cmd('run');
  assert.equal(r.s.notice,'limit');assert.equal(r.s.metrics.local,10);
  assert.deepEqual(r.s.patterns,[end]);assert.equal(r.asks,1);
  for(const board of ['B','C']){
    await r.cmd('board',{board});await r.cmd('manual',{action:move});
    assert.deepEqual(r.s.patterns,[end]);assert.equal(r.s.notice,'frozenDone');
  }
  assert.equal(r.asks,1);
});

test('stale UI commands and stop mid-action cannot cause an additional dispatch',async t=>{
  const r=rig(t);await r.c.start();
  const rev=r.s.revision;
  await r.cmd('manual',{action:move});
  assert.equal(await r.c.command({kind:'model',revision:rev}),false);
  assert.equal(await r.cmd('model',{png:'untrusted'}),false);
  r.after=async()=>{assert.equal(await r.cmd('one'),false);await r.c.command({kind:'stop'})};
  await r.cmd('run');
  assert.equal(r.s.notice,'stopped');assert.equal(r.plays,2);assert.equal(r.asks,0);
});

test('merge old on-disk practice with new in-memory practice without writing until explicit save',async t=>{
  const r=rig(t),prior=createMemory();
  prior.learn([middle]);await prior.save(r.file);const old=fs.readFileSync(r.file);
  await r.c.start();await r.cmd('manual',{action:move});
  await r.cmd('save');assert.equal(r.s.notice,'exists');
  await r.cmd('merge');assert.equal(r.s.notice,'merged');
  assert.deepEqual(r.s.patterns,[middle,end]);assert.deepEqual(fs.readFileSync(r.file),old);
  await r.cmd('save');assert.equal(r.s.unsaved,false);
  assert.deepEqual(JSON.parse(fs.readFileSync(r.file)).patterns,[middle,end]);
});
