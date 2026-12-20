'use strict';
const {link,receipt}=require('./sheet-link.cjs');
const toolPrefix='mcp__reflexloop__reflexloop_sheet_';
const failure=code=>Object.assign(Error('Sheet request refused.'),{code});
function need(ok,code='INVALID_RECEIPT'){if(!ok)throw failure(code)}

// Only keep the order and success of calls. No tool output, session IDs,
// reasoning, text, or raw errors are retained in the returned report.
function trace(id){
  const seq=['status','arm'],ids=new Set();
  let started=false,pending=null,complete=0,final=false,invalid=false;
  function accept(event){
    try{
      need(!invalid);
      switch(event.type){
        case 'session':need(!started&&!final);started=true;break;
        case 'tool_call':{
          const command=seq[complete],args=event.input;
          need(started&&command&&!final&&!pending);
          need(event.tool===toolPrefix+command,'OTHER_TOOL');
          need(typeof event.callId==='string'&&event.callId.length&&!ids.has(event.callId));
          need(args&&typeof args==='object'&&!Array.isArray(args));
          need(command==='status'?Object.keys(args).length===0:
            Object.keys(args).length===1&&args.offerId===id,'ARGUMENTS');
          ids.add(event.callId);pending=event.callId;break;
        }
        case 'tool_result':
          need(pending&&event.callId===pending&&event.status==='completed'&&!event.isError&&event.error==null,'TOOL_FAILED');
          complete++;pending=null;break;
        case 'final':
          need(started&&!final&&!pending&&complete===2,'MISSING_CALL');
          need(typeof event.text==='string'&&event.text.trim()==='ARMED','FINAL_TEXT');
          final=true;break;
        case 'error':case 'aborted':throw failure('RUN_ERROR');
      }
    }catch(err){invalid=true;throw err}
  }
  return {accept,finish(){
    need(!invalid&&started&&final&&complete===2&&!pending,'INCOMPLETE');
    return seq.slice();
  }};
}

// A stalled subprocess or a frozen page must not leave the control socket
// open. Cleanup gets a short independent budget even when the signal fired.
async function until(signal,fn){
  signal.throwIfAborted();
  let onAbort;
  const aborted=new Promise((_,reject)=>{
    onAbort=()=>reject(signal.reason);
    signal.addEventListener('abort',onAbort,{once:true});
  });
  try{return await Promise.race([aborted,fn()])}
  finally{signal.removeEventListener('abort',onAbort)}
}
async function cleanup(fn){
  let timer;
  try{await Promise.race([new Promise(resolve=>{timer=setTimeout(resolve,800)}),fn()])}
  catch{}finally{clearTimeout(timer)}
}

// MCP acknowledges an INTENT. Only the parent can arm the live draft.
// The browser checks the offer one last time in the same JS turn as arm().
async function handoff(host,id,run,{timeout=45000}={}){
  const controller=new AbortController(),stream=trace(id);
  let staged=false,committed=false,closed=false,bridge,checking=false;
  const signal=controller.signal;
  const stop=()=>controller.abort(failure('OWNER_OR_TIMEOUT'));
  const untilMs=Date.now()+timeout;
  const timer=setTimeout(stop,timeout);
  function permitted(){if(Date.now()>=untilMs)stop();signal.throwIfAborted();need(!closed,'CLOSED')}
  async function current(){
    permitted();
    const s=receipt(await until(signal,()=>host.status()));
    permitted();
    need(s?.offerId===id&&s.status==='offered'&&s.written===0&&s.held===0,'OWNER_CHANGED');
    return {status:staged?'armed':'offered',offerId:id,written:0,held:0};
  }
  const stagedHost={
    status:current,
    async arm(key){
      await current();need(key===id&&!staged);staged=true;
      return {status:'armed',offerId:id,written:0,held:0};
    },
    async cancel(key){
      await current();need(key===id);staged=false;
      return host.cancel(id);
    }
  };
  const check=setInterval(async()=>{
    if(checking||closed)return;
    checking=true;
    try{await current()}catch{if(!closed)stop()}finally{checking=false}
  },250);
  try{
    bridge=await until(signal,async()=>{
      const handle=await link(stagedHost,id);
      if(closed||signal.aborted){await handle.close();throw failure('CLOSED')}
      return handle;
    });
    permitted();
    const meta=await until(signal,()=>run(bridge.socket,stream.accept,signal));
    need(typeof meta?.version==='string'&&/^[0-9.]+[-.a-z0-9]*$/i.test(meta.version),'VERSION');
    permitted();
    await until(signal,()=>bridge.close());
    const calls=stream.finish();
    // The SDK checks status before arm. Reconcile both sides of the IPC.
    need(staged&&bridge.events().join(',')==='status,status,arm','BRIDGE_TRACE');
    await current();
    permitted();
    closed=true;
    clearInterval(check);
    const result=receipt(await until(signal,()=>host.arm(id,untilMs)));
    need(result?.offerId===id&&result.status==='armed'&&result.written===0&&result.held===0,'NOT_ARMED');
    committed=true;
    return {calls,events:bridge.events(),version:meta.version};
  }finally{
    closed=true;stop();clearTimeout(timer);clearInterval(check);
    if(bridge)await cleanup(()=>bridge.close());
    // Do not let an abandoned process revoke a more recent offer.
    // The browser compares the ID at the actual cancellation, not just
    // at a preflight. If status itself is hung, still attempt revocation.
    if(!committed)await cleanup(()=>host.cancel(id));
  }
}

module.exports={handoff,trace,toolPrefix,failure};
