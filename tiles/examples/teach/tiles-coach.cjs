'use strict';
// The UI may request one operation on the current observation. The surface
// owns the mouse. Only model and assist can spend a single model request.
const {find,pos}=require('../visual-transfer/vision.cjs');
const {createAimMemory}=require('../../src/aim-memory.cjs');
const {createMemory,shape}=require('../../src/tile-memory.cjs');
const {createSkillRun}=require('../../src/skill-run.cjs');
const {randomInt}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const journalLimit=60;
const newTotals=()=>({closer:0,farther:0,equal:0,still:0,unresolved:0});
const usable=x=>Array.isArray(x)&&x.length===4&&x.every(Number.isSafeInteger);
function adjacent(a,n){
  return usable(a)&&a.every(x=>x>=1&&x<=n)&&Math.abs(a[0]-a[2])+Math.abs(a[1]-a[3])===1;
}
function exact(o,keys){
  return !!o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).sort().join('|')===keys.slice().sort().join('|')&&
    keys.every(k=>Object.hasOwn(o,k));
}
function createCoach({openSurface,decideOne,file,emit,present,saveJournal,seed=()=>randomInt(1,4294967296)}){
  const mem=createMemory();
  const aim=createAimMemory();
  let anticipate=false,priorRow=null,totals=newTotals();
  function detach(){aim.end();priorRow=null}
  function resetAim(){detach();aim.clear();totals=newTotals()}
  const journal=[];
  let round=0,savedRows=0,exportName='',exportFailed=false;
  let surface,board,observation=null,revision=0,op=null,closed=false,loaded=false,unsaved=false;
  let metrics,log=[],notice='intro',phase='ready',last=null,focus=null;
  let assist=null,uses=new Map();
  function state(){
    const patterns=mem.patterns();
    return {board,revision,busy:!!op,phase,notice,loaded,unsaved,geometry:observation?.view.geometry||null,
      aim:{enabled:anticipate,...aim.state(),totals:{...totals}},
      replay:{size:journal.length,limit:journalLimit,saved:savedRows,name:exportName,error:exportFailed},
      patterns,uses:patterns.map(p=>uses.get(shape(p))||0),assist:assist&&{...assist},
      log:log.slice(0,6),last,metrics:{...metrics},focus};
  }
  function update(){
    if(!closed)return emit(state());
  }
  async function enter(next){
    const fresh=await openSurface({variant:next,seed:seed(next),present});
    try{
      if(closed)throw Error();
      // A newly opened surface can still be painting. Only re-observe
      // that same opening. Never redeal or retry a play or a model call.
      let sample;
      try{sample=await fresh.observe()}
      catch(e){
        if(closed)throw e;
        sample=await fresh.observe();
      }
      if(closed)throw Error();
      const previous=surface;
      surface=fresh;observation=sample;board=next;round++;
      metrics={ok:0,local:0,asked:0,cleared:0};log=[];last=focus=null;
      assist=null;uses=new Map();
      detach();totals=newTotals();
      notice=mem.patterns().length?'ready':next==='A'?'intro':'frozen';
      await previous?.close().catch(()=>{});
    }catch(err){
      await fresh.close().catch(()=>{});
      if(observation&&!closed)try{await present(observation.png)}catch{observation=null}
      throw err;
    }
  }
  async function move(command,signal){
    const assisted=command.kind==='assist';
    const total=command.kind==='run'||assisted?10:1;
    const run=command.kind==='manual'||command.kind==='model'?null:createSkillRun({
      match:(sample,pattern)=>find(sample.view,[pattern])?.action??null,
      allowModel:assisted,limit:total
    });
    assist=assisted?{asked:0,local:0,ok:0}:null;
    for(let j=0;j<total;j++){
      if(closed||signal.aborted)break;
      const sample=observation;
      if(!sample){notice='reset';return}
      if(saveJournal&&journal.length>=journalLimit){notice='full';return}
      const patterns=mem.patterns();
      const start=performance.now();
      const choice=run?run.next(sample,patterns):null;
      const source=choice?(choice.source==='model'?'model':'local'):command.kind;
      const trace={mode:command.kind,checked:choice?.checked??0,hit:choice?.hit??null};
      // Only capture observations already used for this attempt. Neither
      // the policy nor the model is given access to the journal.
      const row={board,round,source,trace,status:'unknown',action:null,known:patterns.length,
        cleared:0,added:0,before:saveJournal?Buffer.from(sample.png):null,first:null,after:null};
      try{
        if(source!=='local'||choice?.source==='miss')detach();
        const more=j+1<total&&(!saveJournal||journal.length+1<journalLimit);
        const ok=await single(command,signal,sample,patterns,row,choice,more);
        if(run&&choice.source!=='miss')run.acknowledge(choice,ok);
        if(!ok)return;
      }finally{
        if(!closed&&saveJournal){
          row.elapsedMs=Math.round(performance.now()-start);
          journal.push(row);
        }
      }
      if(total>1){
        phase='ready';await update();
        if(j===total-1)notice=assisted?'assistDone':'limit';
      }
    }
  }
  async function single(command,signal,sample,patterns,row,choice,more){
    const {source}=row;
    let action;
    if(command.kind==='manual'){
      action=command.action;
    }else if(source==='model'){
      phase='model';notice=assist?'assistWait':'waiting';focus=null;
      await update();
      if(closed||signal.aborted){row.status='stopped';return}
      try{
        metrics.asked++;if(assist)assist.asked++;
        const decision=Promise.resolve(decideOne(sample.png,patterns,signal));
        // Drain the outstanding work even if the display disconnects.
        const [answer,display]=await Promise.allSettled([decision,Promise.resolve().then(update)]);
        if(answer.status!=='fulfilled'||display.status!=='fulfilled')throw Error();
        action=answer.value;
      }
      catch{row.status=signal.aborted?'stopped':'unavailable';notice='unavailable';return}
    }else{
      if(choice.source==='miss'){
        row.status='miss';notice=assist?'assistMiss':patterns.length?'miss':'empty';focus=null;return;
      }
      action=choice.action;
    }
    if(closed||signal.aborted){row.status='stopped';return}
    if(!adjacent(action,sample.view.geometry.n)){row.status='invalid';notice='invalid';return}
    row.action=action.slice();
    phase='playing';focus=action.slice();
    notice=source==='local'?'reusing':source==='manual'?'teaching':'modelMove';
    await update();
    if(closed||signal.aborted){row.status='stopped';return}
    const g=sample.view.geometry;
    const moves=anticipate&&source==='local'&&(command.kind==='run'||command.kind==='assist');
    const draft=moves?aim.stage({
      min:pos(g,[1,1]),max:pos(g,[g.n,g.n]),learn:board==='A',more,
      target:pos(g,action.slice(0,2)),from:pos(g,action.slice(2))
    }):null;
    // Once either mouse press may have happened, never replay against
    // an earlier frame, even after a missing acknowledgement.
    observation=null;
    let result;
    try{
      result=await surface.play(sample,action,signal,saveJournal?png=>{row.first??=png}:undefined,
        draft?.point??undefined);
      if(closed)return;
      observation=await surface.observe();
    }catch{
      focus=null;
      if(!closed&&signal.aborted)try{observation=await surface.observe()}catch{}
      row.status=observation?'stopped':'unknown';
      notice=observation?'stopped':'reset';return;
    }
    focus=null;
    if(closed)return;
    const ok=result.ok===true;
    if(draft){
      const {motion,resolved}=aim.commit(draft,result.prepared??null,ok&&!signal.aborted);
      if(resolved){
        priorRow.motion=resolved.motion;
        totals[resolved.result]++;totals.unresolved--;
      }
      if(motion){row.motion=motion;totals.unresolved++}
      priorRow=motion?row:null;
    }
    let added=0;
    if(ok){
      metrics.ok++;metrics.cleared+=result.cleared;
      if(assist)assist.ok++;
      if(source==='local'){
        metrics.local++;if(assist)assist.local++;
        const key=shape(patterns[choice.hit-1]);
        uses.set(key,(uses.get(key)||0)+1);
      }
      // User/model demonstrations provide the teaching signal. Frozen
      // layouts and self-issued actions never enlarge the library.
      if(board==='A'&&source!=='local'&&!signal.aborted&&result.learned.length){
        added=mem.learn(result.learned);
        if(added)unsaved=true;
      }
    }
    last={source,action:action.slice(),ok,cleared:result.cleared,added,hit:row.trace.hit};
    Object.assign(row,{status:ok?'ok':'failed',cleared:result.cleared,added,
      after:saveJournal?Buffer.from(observation.png):null});
    log.unshift(last);log.length=Math.min(log.length,6);
    notice=!ok?'failed':added?'learned':source==='local'?'localDone':board!=='A'?'frozenDone':
      result.learned.length?'known':'unclear';
    return ok&&!signal.aborted;
  }
  async function operate(command,signal){
    switch(command.kind){
      case 'anticipate':
        if(!exact(command,['revision','kind','enabled'])||typeof command.enabled!=='boolean')return false;
        anticipate=command.enabled;break;
      case 'resetAim':
        if(!exact(command,['revision','kind']))return false;
        resetAim();break;
      case 'board':
        if(!exact(command,['revision','kind','board'])||!['A','B','C'].includes(command.board))return false;
        phase='loading';await update();await enter(command.board);break;
      case 'manual':
        if(!exact(command,['revision','kind','action'])||!usable(command.action))return false;
        await move(command,signal);break;
      case 'one':case 'run':case 'model':case 'assist':
        if(!exact(command,['revision','kind']))return false;
        if(command.kind==='assist'&&board!=='A'&&!mem.patterns().length)return false;
        await move(command,signal);break;
      case 'export':case 'discard':
        if(!saveJournal||!journal.length||!exact(command,['revision','kind']))return false;
        if(command.kind==='discard'){
          journal.length=0;savedRows=0;exportName='';exportFailed=false;
          if(notice==='full')notice=mem.patterns().length?'ready':board==='A'?'intro':'frozen';
          break;
        }
        phase='memory';await update();signal.throwIfAborted();
        try{
          exportName=await saveJournal(journal.slice());
          savedRows=journal.length;exportFailed=false;
        }catch{exportFailed=true}
        break;
      case 'load':case 'merge':case 'save':case 'forget':case 'remove':
        if(!exact(command,['revision','kind']))return false;
        phase='memory';await update();signal.throwIfAborted();
        try{
          if(command.kind==='merge'){
            const current=mem.patterns();
            await mem.restore(file);
            loaded=true;unsaved=mem.learn(current)>0;resetAim();
            notice=unsaved?'merged':'loaded';
          }else if(command.kind==='load'){
            if(unsaved){notice='dirty';break}
            await mem.restore(file);loaded=true;unsaved=false;notice='loaded';resetAim();
          }else if(command.kind==='save'){
            if(!mem.patterns().length){notice='empty';break}
            await mem.save(file);loaded=true;unsaved=false;notice='saved';
          }else if(command.kind==='forget'){
            mem.clear();unsaved=false;notice='forgot';resetAim();
          }else{
            if(!loaded){notice='needLoad';break}
            await mem.remove(file);loaded=false;unsaved=!!mem.patterns().length;notice='removed';
          }
        }catch(err){
          const known={TILE_LOAD_FIRST:'exists',TILE_CHANGED:'changed',ENOENT:'missing'};
          notice=Object.hasOwn(known,err.code)?known[err.code]:['load','merge'].includes(command.kind)?'loadError':'storeError';
        }
        break;
      default:return false;
    }
    return true;
  }
  async function command(value){
    if(closed)return false;
    if(exact(value,['kind'])&&value.kind==='stop'){
      if(!op||!['playing','model','ready'].includes(phase))return false;
      op.abort();notice='stopping';await update();return true;
    }
    if(op||!value||value.revision!==revision)return false;
    const task=new AbortController();
    op=task;revision++;
    try{return await operate(value,task.signal)}
    catch{notice=!observation?'reset':value.kind==='board'?'boardError':'unavailable';return false}
    finally{
      detach();
      if(task.signal.aborted&&observation)notice='stopped';
      if(!observation)notice='reset';
      focus=null;op=null;phase='ready';revision++;
      await update();
    }
  }
  async function close(){
    if(closed)return;
    closed=true;op?.abort();journal.length=0;resetAim();
    await surface?.close().catch(()=>{});
  }
  return {start:()=>command({kind:'board',board:'A',revision:0}),command,close,state};
}
module.exports={createCoach,adjacent};
