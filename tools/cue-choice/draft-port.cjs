'use strict';
// Local child of reflexloop_draft.py. Python owns the page and executes
// only the local draft-dom module. No script, URL or command crosses out.
const {attachDraftTable,createDraftMemory,openDraftMemory,eraseStoredDraftMemory}=require('./playwright/index.cjs');
const {openRoutineMemory}=require('./playwright/draft-memory.cjs');
const {eraseRoutine}=require('./playwright/draft-store.cjs');
const {once}=require('node:events');
const {createTargetHarness,checkHarness,rgbPlane}=require('./sdk.cjs');
const limit=12*1024*1024;
function need(ok){if(!ok)throw Error('invalid-draft-port');}
async function* messages(){
  let pending=[],size=0;
  for await(const bytes of process.stdin){
    let pos=0;
    while(pos<bytes.length){
      const index=bytes.indexOf(10,pos);
      const part=bytes.subarray(pos,index<0?bytes.length:index);
      size+=part.length;need(size<=limit);
      pending.push(part);
      if(index<0)break;
      const raw=Buffer.concat(pending,size);
      const m=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
      need(m&&Object.getPrototypeOf(m)===Object.prototype);
      pending=[];size=0;pos=index+1;
      yield m;
    }
  }
  need(size===0);
}
async function send(value){
  const line=JSON.stringify(value)+'\n';
  need(Buffer.byteLength(line)<=limit);
  if(!process.stdout.write(line))await once(process.stdout,'drain');
}
function needAvailable(memory){
  if(memory.counts().blocked)throw Object.assign(Error('review'),{code:'draft-memory-review'});
}
let routine;
function releaseRoutine(){
  if(routine?.memory.counts().closed)routine.discard();
  else if(routine)routine.memory.discardAndClose();
  routine=undefined;
}
async function main(){
  const input=messages(),temporary=createDraftMemory();
  const {value:init}=await input.next();
  if(init?.op==='check'&&Object.keys(init).length===1){
    try{await send({profile:checkHarness()});}
    catch(e){await send({error:e.code==='harness-isolation'?e.code:'harness-unavailable'});}
    return;
  }
  need(init?.op==='open'&&typeof init.visual==='boolean'&&typeof init.scope==='string'&&
    init.scope.trim()===init.scope&&init.scope.length>0&&init.scope.length<=256);
  need(init.deepseek===undefined||(init.deepseek===true&&init.visual&&init.allowUpload===true));
  need(init.watchAgent===undefined||init.watchAgent===true&&!init.visual&&!init.deepseek);
  let segments;
  const inferred=init.discoverPages===true;
  const durable=init.routineStore!==undefined;
  const pixels=init.pixelsOnly===true;
  if(pixels)need(init.deepseek&&init.visualMenu===true&&!inferred&&!durable&&
    !init.recordRoute&&!init.recordSegments&&!init.storage&&!init.watchAgent);
  if(durable)need(inferred&&!init.storage&&!init.radioGroup&&!init.relativeChoice);
  if(inferred){
    need(init.recordSegments===undefined&&!init.storage&&typeof init.recordRoute==='string');
    segments=new Map();
  }
  if(init.recordSegments!==undefined){
    need(typeof init.recordRoute==='string'&&Array.isArray(init.recordSegments)&&!init.storage&&
      init.recordSegments.length>=2&&init.recordSegments.length<=8);
    segments=new Map(init.recordSegments);
    need(segments.size===init.recordSegments.length);
    for(const [caption,slug] of segments)need(typeof caption==='string'&&typeof slug==='string'&&
      /^[a-zA-Z0-9_-]{1,64}$/.test(slug));
  }
  const harness=init.deepseek?createTargetHarness({allowScreenshots:true}):undefined;
  const session=new AbortController();
  if(harness){
    const cancel=()=>session.abort();
    process.on('SIGTERM',cancel);
    process.stdin.once('end',cancel);
  }
  let serial=0,available=false,external;
  async function ask(kind,data){
    const seq=++serial;
    await send({seq,kind,data});
    const {value:msg}=await input.next();
    need(msg?.seq===seq&&Object.hasOwn(msg,'answer')&&Object.keys(msg).length===2);
    return msg.answer;
  }
  // Match the existing adapter's narrow page interface. Never serialize
  // evaluate's JavaScript argument or accept application-supplied scripts.
  const page={
    evaluateHandle:async()=>({
      evaluate:(_,cmd)=>ask('dom',cmd),
      dispose:async()=>{}
    }),
    async screenshot(){
      need(init.visual);
      const text=await ask('capture',{});
      need(typeof text==='string'&&text.length<=limit);
      const png=Buffer.from(text,'base64');
      need(png.length<=8*1024*1024&&png.toString('base64')===text);
      return png;
    }
  };
  const image=({png,width,height,goal})=>({png:png.toString('base64'),width,height,goal});
  async function propose(frame,{signal}){
    if(!harness)return ask('image',image(frame));
    const receipt=external;
    if(!available){receipt.outcome='budget';return {op:'stop'};}
    receipt.outcome='preflight';
    try{
      const decision=await harness.decide(frame,{signal,beforeSend:async crop=>{
        signal.throwIfAborted();
        // The Harness normalizes PNGs. The transport bytes can differ, but
        // the authorized image must depict the same unmodified RGB pixels.
        need(crop.width===frame.width&&crop.height===frame.height&&crop.goal===frame.goal&&
          (crop.png.equals(frame.png)||rgbPlane(crop.png).pixels.equals(rgbPlane(frame.png).pixels)));
        const ok=await ask('upload',image(crop));
        signal.throwIfAborted();
        receipt.outcome=ok===true?'authorized':'denied';
        return ok===true;
      }});
      receipt.outcome=decision.op;
      return decision;
    }catch(e){
      if(receipt.outcome==='denied')return {op:'stop'};
      receipt.outcome='failed';
      throw e;
    }
  }
  const planner=init.watchAgent?{
    agentOwnsInput:true,
    agentStep:async goal=>need(await ask('agentStep',goal)===true),
    verifyObserved:(task,goal,{mapping})=>ask('verifyObserved',{task,goal,mapping})
  }:init.visual?{allowScreenshots:true,decideFromImage:propose,
    labelOnly:!!harness}:{decide:task=>ask('decide',task)};
  await send({ready:true});
  for(;;){
    const {value:m}=await input.next();
    if(!m||m.op==='close')return;
    if(routine?.publish){
      // No visits or second save while the staged file is awaiting approval.
      need(m.op==='routine-commit'&&Object.keys(m).length===1);
      const receipt=routine.publish();
      routine=undefined;
      await send({receipt});continue;
    }
    if(pixels)need(m.op==='menu');
    if(durable&&m.op==='routine-open'){
      need(!routine);
      try{
        routine=openRoutineMemory(init.routineStore);
        needAvailable(routine.memory);
        segments.clear();
        await send({workflow:routine.workflow,expires:routine.expires});
      }catch(e){
        releaseRoutine();
        const reason=/^(?:vault|draft)-[a-z-]+$/.test(e?.code)?e.code:'draft-transaction-failed';
        await send({error:reason});
      }
      continue;
    }
    if(durable&&m.op==='routine-erase'){
      need(!routine);
      eraseRoutine(init.routineStore);
      await send({erased:true});continue;
    }
    if(durable){
      need(routine);
      if(m.op==='routine-save'){
        need(routine.visited&&m.count===routine.memory.counts().tasks);
        routine.publish=routine.memory.prepare(m.workflow);
        await send({prepared:true});continue;
      }
      if(m.op==='routine-release'){
        // Only before the first row attempt, e.g. an unapproved destination.
        need(!routine.visited);
        routine.memory.saveAndClose(routine.workflow);
        routine=undefined;
        await send({released:true});continue;
      }
    }
    if(m.op==='menu'){
      // The page, URL, expected order and candidate list stay in Python.
      // Use exactly the same target-only preflight and grant as for rows.
      need(init.visualMenu===true&&harness&&(inferred||pixels)&&!init.storage&&
        typeof m.goal==='string'&&typeof m.png==='string');
      const png=Buffer.from(m.png,'base64');
      need(png.length>=57&&png.length<=8*1024*1024&&png.toString('base64')===m.png);
      available=true;
      external={outcome:'unused'};
      const frame={png,width:png.readUInt32BE(16),height:png.readUInt32BE(20),goal:m.goal};
      try{
        const answer=await propose(frame,{signal:session.signal});
        await send({menu:answer,outcome:external.outcome});
      }catch(e){
        const code=/^(?:harness-[a-z-]+|bad-frame)$/.test(e?.code)?e.code:'harness-failed';
        await send({menu:null,outcome:'failed',reason:code});
      }
      continue;
    }
    if(m.op==='erase'){
      need(init.storage&&Object.keys(m).length===1);
      eraseStoredDraftMemory(init.storage);
      await send({erased:true});continue;
    }
    need(m.op==='visit'&&typeof m.instruction==='string'&&typeof m.caption==='string'&&
      typeof m.on==='boolean'&&typeof m.reuseChoice==='boolean'&&Number.isSafeInteger(m.dispatchWithinMs));
    available=m.available===true;
    external={outcome:'unused'};
    let result,memory,attempted=false;
    try{
      // Keep the lock for one request only. A dropped pipe leaves a review
      // marker rather than a prior choice that might have taken effect.
      if(durable)routine.visited=true;
      memory=durable?routine.memory:init.storage?openDraftMemory(init.storage):temporary;
      needAvailable(memory);
      if(inferred){
        need(typeof m.segment==='string'&&/^[a-zA-Z0-9_-]{1,64}$/.test(m.segment));
        if(!segments.has(m.caption)){
          need(segments.size<8&&![...segments.values()].includes(m.segment));
          segments.set(m.caption,m.segment);
        }
        need(segments.get(m.caption)===m.segment);
      }else need(m.segment===undefined);
      if(segments)need(segments.has(m.caption));
      const learnedRoute=segments?init.recordRoute+'/'+segments.get(m.caption):init.recordRoute;
      const transfer=m.transferRoute!==undefined;
      if(transfer)need(init.transfer===true&&inferred&&m.reuseChoice&&!init.storage&&
        typeof m.transferRoute==='string'&&m.transferRoute!==learnedRoute);
      need(m.transferColumns===undefined||transfer);
      const adapter=await attachDraftTable({page,memory,scope:init.scope,caption:m.caption,
        ...(transfer?{transferFrom:learnedRoute,transferColumns:m.transferColumns}:{}),
        recordRoute:transfer?m.transferRoute:learnedRoute,
        discover:true,radioGroup:init.radioGroup,relativeChoice:init.relativeChoice,
        reversibleDraft:true,...planner,imageAvailable:!harness||available,
        approve:(task,goal,{mapping})=>ask('approve',{task,goal,mapping})});
      try{
        attempted=true;
        result=await adapter.run({instruction:m.instruction,recordId:m.recordId,on:m.on,reuseChoice:m.reuseChoice,
          dispatchWithinMs:m.dispatchWithinMs,signal:session.signal});
      }finally{await adapter.close();}
      if(init.storage){
        need(await ask('commit',{status:result.status,dispatched:result.dispatched})===true);
        const receipt=memory.saveAndClose();
        result={...result,storage:receipt};
      }
    }catch(e){
      if(!init.storage)throw e;
      const reason=/^(?:vault|draft)-[a-z-]+$/.test(e?.code)?e.code:'draft-transaction-failed';
      const inspect=attempted||reason==='draft-memory-review';
      result={status:inspect?'inspect':'handoff',reason,dispatched:attempted?result?.dispatched??null:false};
    }finally{
      if(init.storage&&memory&&!memory.counts().closed)memory.reviewAndClose();
    }
    if(result.reason==='draft-image-unavailable')external.outcome='budget';
    if(harness)result={...result,harness:{...external}};
    await send({result});
    if(result.status==='inspect')return;
  }
}
main().finally(releaseRoutine).catch(()=>{process.exitCode=1;process.stdin.destroy();});
