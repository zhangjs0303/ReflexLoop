// A scoped editing host for tab-separated local drafts. No network or file access.
// The host supplies column identity and row grouping. The lesson supplies an
// ordered click pair and its observed effect. Real values only live in this host.
(function(root,build){
  'use strict';
  if(typeof module==='object'&&module.exports)module.exports=build(
    require('./tab-text.js'),require('./episode-pattern.js'),require('./guarded-episode.js'),require('./row-exceptions.js'));
  else root.SheetPractice=build(root.TabText,root.EpisodePattern,root.GuardedEpisode,root.RowExceptions);
})(globalThis,(tab,patterns,guard,exceptions)=>{
  'use strict';
  const lock=Object.freeze;
  const word=v=>typeof v==='string'&&v.trim().length>0&&!/[\p{Default_Ignorable_Code_Point}]/u.test(v);
  const table=t=>lock({headers:lock(t.headers.slice()),rows:lock(t.rows.map(row=>lock(row.slice())))});
  function need(ok,message){if(!ok)throw Error(message)}
  function signature(headers){return JSON.stringify(headers.slice().sort())}
  const shape=values=>values.map(v=>[v===''?null:1]);
  const scope='copy-one-value-within-group';
  // This is a declared owner policy, not a claim about observed examples.
  const policy=[true,false].flatMap(same=>[true,false].map(clear=>
    ({facts:{same,clear},allow:same&&clear})));
  function groups(t,g,c){
    const found=new Map();
    for(const row of t.rows){
      const k=row[g],val=row[c];
      if(!found.has(k))found.set(k,new Set());
      if(val!=='')found.get(k).add(val);
    }
    return found;
  }
  function demonstration(t,{group,column,from,to,approve}){
    need(approve===true,'请先确认同组内复制的范围。');
    const g=t.headers.indexOf(group),c=t.headers.indexOf(column);
    need(g>=0&&c>=0&&g!==c,'请选择分组列以外的字段。');
    need([from,to].every(i=>Number.isInteger(i)&&i>=0&&i<t.rows.length)&&Math.abs(from-to)===1,
      '请点同一列上下相邻的两个格子。');
    const a=t.rows[from],b=t.rows[to],v=a[c];
    need(word(v)&&b[c]==='','先点有内容的格子，再点空格。');
    need(word(a[g])&&a[g]===b[g],'两行必须有相同且非空的分组值。');
    need(groups(t,g,c).get(a[g]).size===1,'该组有多个不同的值，不能用来示范。');
    const lo=Math.min(from,to),before=shape([t.rows[lo][c],t.rows[lo+1][c]]);
    const changed=t.rows.map(r=>r.slice());changed[to][c]=v;
    const draft=table({headers:t.headers,rows:changed});
    tab.serialize(draft);
    const after=shape([draft.rows[lo][c],draft.rows[lo+1][c]]);
    const pattern=patterns.compile({id:'verified-pair',before,after,verified:true,
      clicks:[[from-lo,0],[to-lo,0]]},{scope});
    const listener=guard.create({scope,bank:[pattern],keys:['same','clear'],examples:policy});
    return {draft,skill:lock({listener,schema:signature(t.headers),group,column,delta:to-from,rules:lock([])})};
  }

  // Only the selected field may change. Check all groups before any copy.
  // An earlier row in the SAME staged batch may relay a value down a run
  // of adjacent blanks. A break in the group ends that chain.
  function propose(t,skill,revision){
    if(!skill||skill.schema!==signature(t.headers))return {reason:'schema',edits:[],holds:[]};
    const g=t.headers.indexOf(skill.group),c=t.headers.indexOf(skill.column);
    const distinct=groups(t,g,c),rows=t.rows.map(r=>r.slice()),edits=[],holds=[];
    const step=skill.delta,order=rows.map((_,i)=>i);
    if(step===-1)order.reverse();
    const origins=order.map((_,j)=>j);
    for(const to of order){
      if(rows[to][c]!=='')continue;
      const from=to-step,src=rows[from],key=rows[to][g],values=distinct.get(key);
      const hold=reason=>holds.push(lock({to,column:c,reason}));
      if(!word(key)){hold('missing-key');continue}
      if(values.size>1){hold('conflict');continue}
      if(!src||!word(src[c])){hold('no-source');continue}
      const lo=Math.min(to,from),same=src[g]===key;
      if(same&&skill.rules.length){
        const verdict=exceptions.decide(skill.rules,t,to);
        if(verdict!=='pass'){hold(verdict);continue}
      }
      const view=()=>({scope,revision,grid:shape([rows[lo][c],rows[lo+1][c]]),
        facts:{same,clear:values.size===1&&values.has(src[c])}});
      const offer=skill.listener.offer(view());
      if(offer.status!=='ready'){hold(same?'review':'boundary');continue}
      const action=skill.listener.take(offer.ticket,view());
      if(action.status!=='candidate'||action.clicks.length!==2||
         action.clicks[0][0]+lo!==from||action.clicks[1][0]+lo!==to||
         action.clicks.some(pt=>pt[1]!==0)||action.after.some(row=>row[0]!==1)){
        hold('review');continue;
      }
      need(same&&word(src[c])&&values.has(src[c])&&rows[to][c]==='','目标变化，草稿未写入。');
      origins[to]=origins[from];rows[to][c]=src[c];
      edits.push(lock({from,to,origin:origins[to],column:c}));
    }
    // Bound expansion in bytes before materializing an export.
    const current=tab.serialize(t),enc=new TextEncoder();
    let remaining=1048576-enc.encode(current).length;
    for(const e of edits){
      const value=t.rows[e.origin][c];
      const charge=enc.encode(value).length+(/["\t\r\n]/u.test(value)?2+value.split('"').length-1:0);
      remaining-=charge;
      need(remaining>=0,'填充后会超过 1 MiB，原表已保留。');
    }
    const draft=table({headers:t.headers,rows});
    tab.serialize(draft);
    return {draft,edits,holds,reason:edits.length?'ready':'nothing'};
  }

  function create({now=()=>performance.now(),wallNow=()=>Date.now(),uuid=()=>crypto.randomUUID()}={}){
    let t=null,prior=null,skill=null,revision=0,stage='idle',since=0,last=0,ttl=0,id=null;
    let wallSince=0,wallLast=0,remainingMs=0;
    let edits=[],holds=[],reason='',epoch=0,basis=null;
    function stop(next){
      stage=next;id=null;remainingMs=0;epoch++;
    }
    function live(){
      if(!id)return;
      // Some hosts pause performance.now() during sleep. Neither clock may
      // grant extra time and a backward clock jump invalidates the offer.
      const stamp=now(),wall=wallNow();
      remainingMs=ttl-Math.max(stamp-since,wall-wallSince);
      if(!Number.isFinite(stamp)||!Number.isFinite(wall)||stamp<last||wall<wallLast||remainingMs<=0)stop('expired');
      else{last=stamp;wallLast=wall}
    }
    function status(){
      live();
      return lock({status:stage,offerId:id,written:stage==='done'?edits.length:0,
        held:reason!=='invalid'&&['done','held'].includes(stage)?holds.length:0});
    }
    function inspect(){
      const lesson=skill?lock({group:skill.group,column:skill.column,delta:skill.delta}):null;
      const current=status();
      return lock({sheet:t,revision,lesson,reason,canUndo:!!prior,
        rules:skill?.rules||lock([]),canCorrect:!!basis&&!id&&stage!=='running',
        edits:lock(edits.slice()),holds:lock(holds.slice()),...current,remainingMs});
    }
    function dirty(){
      stop('idle');revision++;edits=[];holds=[];reason='';basis=null;
    }
    function cancel(ref){
      live();
      if(id&&ref===id)stop('canceled');
      return status();
    }
    function offer(duration=60000){
      stop('idle');
      need(!!skill&&Number.isFinite(duration)&&duration>0&&duration<=60000,'需要先教一次，授权最长一分钟。');
      const key=uuid();
      need(typeof key==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key),'无法创建本地授权。');
      id=key;since=last=now();wallSince=wallLast=wallNow();ttl=duration;stage='offered';
      if(!Number.isFinite(since)||!Number.isFinite(wallSince))stop('expired');
      return status();
    }
    function arm(ref){
      live();
      if(stage==='offered'&&id===ref)stage='armed';
      return status();
    }
    function teach(options){
      stop('idle');
      need(t,'请先粘贴表格。');
      const result=demonstration(t,options);
      prior={t,skill};dirty();t=result.draft;skill=result.skill;
      edits=[lock({from:options.from,to:options.to,column:t.headers.indexOf(skill.column),origin:options.from})];
      reason='taught';stage='done';return inspect();
    }
    // A host may require UI receipts. Nothing is published until ALL attempted
    // cell presses were acknowledged and the original document is still active.
    function perform(ack){
      const ticket=++epoch,doc=t,version=revision,lesson=skill;
      const valid=()=>{live();return ticket===epoch&&doc===t&&version===revision&&lesson===skill&&stage==='running'};
      const staged=propose(doc,lesson,version);
      if(!valid())return inspect();
      if(staged.reason==='schema'){
        reason='schema';stop('held');return inspect();
      }
      if(ack!==undefined){
        need(typeof ack==='function','缺少格子核验。');
        for(const e of staged.edits)for(const row of [e.from,e.to]){
          if(!valid())return inspect();
          if(ack(row,e.column,doc.rows[row][e.column],version)!==true){
            if(valid()){reason='stale';stop('held')}
            return inspect();
          }
        }
      }
      if(!valid())return inspect();
      if(staged.edits.length){
        prior={t,skill};basis=t;t=staged.draft;revision++;
        edits=staged.edits;
      }
      if(!staged.edits.length&&staged.holds.some(h=>h.reason==='uncertain')&&!basis)basis=t;
      holds=staged.holds;reason=staged.reason;
      stop(staged.edits.length?'done':'held');
      return inspect();
    }
    function apply(ack){
      need(t&&skill,'请先示范一次。');
      stop('running');
      try{return perform(ack)}
      catch(e){if(stage==='running')stop('held');throw e}
    }
    // A fresh paste always consumes an outstanding offer, even if it is invalid.
    // The preflight callback renders the original, before any synthetic action.
    function load(text,render,ack){
      live();
      const auto=stage==='armed',message=stage==='expired'?'expired':'idle';
      if(auto){stage='running';epoch++}else stop(message);
      let parsed;
      try{parsed=table(tab.parse(text))}
      catch(e){stop('held');reason='invalid';throw e}
      revision++;t=parsed;prior=null;basis=null;edits=[];holds=[];reason='';
      const ticket=epoch;
      try{
        if(render)render(inspect());
        live();
        return auto&&stage==='running'&&epoch===ticket?perform(ack):inspect();
      }catch(e){if(stage==='running')stop('held');throw e}
    }
    // Corrections are local and owner-initiated. Replan from the original
    // sheet, not from cells that this very batch has already populated.
    // This also retracts every downstream edit that lost its only source.
    function planFeedback({revision:version,to,kind,field=null}){
      live();
      need(basis&&t&&skill&&version===revision&&!id&&stage!=='running','表格或授权已变化，请重新选择。');
      need(Number.isInteger(to)&&to>=0&&to<t.rows.length,'无效行号。');
      const col=t.headers.indexOf(skill.column);
      need(col>=0&&basis.rows[to][col]==='','只能纠正本批次补格。');
      let rules;
      if(kind==='reject'){
        need(edits.some(e=>e.to===to&&e.column===col),'这格并非本次补入。');
        const options=exceptions.choices(basis,to,skill.group,skill.column);
        rules=exceptions.remember(skill.rules,options,field);
      }else{
        need(kind==='allow'&&field===null&&holds.some(h=>h.to===to&&h.column===col&&h.reason==='uncertain'),
          '只能在部分匹配的行确认放行。');
        rules=exceptions.allow(skill.rules,basis,to);
      }
      const next=lock({...skill,rules});
      const staged=propose(basis,next,revision);
      const was=new Set(edits.map(e=>e.to)),will=new Set(staged.edits.map(e=>e.to));
      const removed=lock([...was].filter(i=>!will.has(i)));
      const added=lock([...will].filter(i=>!was.has(i)));
      need(kind==='reject'?removed.includes(to)&&!added.length:added.includes(to)&&!removed.length,
        '这次反馈与原条件不一致，草稿未改动。');
      for(const i of was)if(will.has(i))need(t.rows[i][col]===staged.draft.rows[i][col],'保留格的内容已变化。');
      return {next,staged,preview:lock({removed,added,rules})};
    }
    function previewFeedback(options){return planFeedback(options).preview}
    function feedback(options,ack){
      need(options?.approve===true,'请先核对受影响的行。');
      const {next,staged,preview}=planFeedback(options);
      const doc=t,old=skill,version=revision;
      stop('running');const ticket=epoch;
      const valid=()=>ticket===epoch&&stage==='running'&&doc===t&&old===skill&&version===revision;
      try{
        const shrink=new Set(preview.removed),grow=new Set(preview.added);
        if(ack!==undefined){
          need(typeof ack==='function','缺少格子核验。');
          const presses=edits.filter(e=>shrink.has(e.to)).map(e=>[e.to,e.column]);
          for(const e of staged.edits)if(grow.has(e.to))presses.push([e.from,e.column],[e.to,e.column]);
          for(const [row,col] of presses){
            need(valid()&&ack(row,col,doc.rows[row][col],version)===true&&valid(),
              '核对时画面有变，纠正未提交。');
          }
        }
        need(valid(),'表格已经变化，纠正未提交。');
        prior={t,skill,basis,edits,holds,reason,feedback:true};
        t=staged.draft;skill=next;edits=staged.edits;holds=staged.holds;
        reason='corrected';revision++;stop(edits.length?'done':'held');
        return inspect();
      }catch(err){if(valid())stop('idle');throw err}
    }
    function undo(){
      stop('idle');if(!prior)return inspect();
      const before=prior;prior=null;dirty();
      ({t,skill}=before);
      if(before.feedback){
        ({basis,edits,holds,reason}=before);
        stop(edits.length?'done':'held');
      }
      return inspect();
    }
    function forget(){
      dirty();skill=null;prior=null;return inspect();
    }
    function clear(){t=null;return forget()}
    function output(){need(t,'当前没有表格。');return tab.serialize(t)}
    const remote=lock({status,arm,cancel});
    return lock({inspect,load,offer,teach,undo,forget,clear,apply,previewFeedback,feedback,output,...remote,remote});
  }
  return lock({create});
});
