'use strict';
// Private request/response worker for reflexloop_switch.py. No HTTP listener,
// GUI APIs, shell commands, model imports or credentials. One pilot per pipe.
const {createSwitchPilot}=require('./switch-pilot.cjs');
const {withSwitchStartup}=require('./switch-startup.cjs');
const {once}=require('node:events');
const MAX=8*1024*1024,LIMIT=12*1024*1024;
const need=b=>{if(!b)throw Error('invalid-switch-port');};
const record=v=>v&&Object.getPrototypeOf(v)===Object.prototype;
const shape=(o,keys)=>record(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
async function* messages(){
  const buffer=Buffer.alloc(LIMIT);let size=0;
  for await(const chunk of process.stdin){
    let start=0;
    while(start<chunk.length){
      const i=chunk.indexOf(10,start),end=i===-1?chunk.length:i;
      need(size+end-start<=LIMIT);
      size+=chunk.copy(buffer,size,start,end);start=end+1;
      if(i===-1)break;
      const s=buffer.toString('utf8',0,size);
      const m=JSON.parse(s);
      need(record(m)&&Buffer.from(s,'utf8').equals(buffer.subarray(0,size)));
      buffer.fill(0,0,size);size=0;
      yield m;
    }
  }
  need(size===0);
}
function frame(m){
  need(shape(m,['png','version'])&&typeof m.png==='string'&&m.png.length<=4*Math.ceil(MAX/3));
  const png=Buffer.from(m.png,'base64');
  need(png.length<=MAX&&png.toString('base64')===m.png);
  return {png,version:m.version};
}
// One visit, one queued instruction. Never serialize the pilot's private
// ticket or let the owner invent sample times. The owner bounds the entire
// transaction (including the queue) and pins intent as soon as it arrives.
async function onArrival(pilot,ask,request){
  const {maxFrames,earlyLayout,allowLocal,timeoutMs,dispatchWithinMs}=request;
  const until=new AbortController(),start=performance.now();
  let arrived;
  const incoming=ask('goal',{}).catch(()=>null).finally(()=>{
    arrived=performance.now();
    until.abort();
  });
  const {ticket,...leadIn}=await pilot.observeVisit({until:until.signal,maxFrames,
    readLayout:earlyLayout,timeoutMs:Math.min(10000,timeoutMs)});
  const stop=(reason,status='handoff')=>({status,reason,route:'none',leadIn,
    dispatched:false,pendingHost:!!leadIn.pendingHost});
  if(!['observed','empty'].includes(leadIn.status))return stop(leadIn.reason,leadIn.status);
  const message=await incoming;
  if(!message)return stop('goal-declined');
  need(shape(message,['text','on','revision'])&&Number.isSafeInteger(message.revision)&&message.revision>=0);
  const {text,on,revision}=message;
  // A late capture may have finished after the instruction arrived. Do
  // not start another scan with a fresh dispatch window. Python enforces
  // the original, stricter deadlines including both transport directions.
  const now=performance.now(),remaining=timeoutMs-Math.ceil(now-start);
  const dispatch=Math.min(remaining,dispatchWithinMs-Math.ceil(now-arrived));
  if(dispatch<1)return stop('dispatch-expired');
  const result=await pilot.runPlanned({visitTicket:ticket,earlyLayout,allowLocal,
    timeoutMs:remaining,dispatchWithinMs:dispatch,revision:()=>revision,decide:()=>({text,on})});
  return {...result,leadIn};
}

async function main(resources){
  const input=messages();let serial=0,visit=0;
  async function send(data){
    const line=JSON.stringify(data)+'\n';need(Buffer.byteLength(line)<=LIMIT);
    if(!process.stdout.write(line))await once(process.stdout,'drain');
  }
  // A single independent goal may finish before or after host I/O. Only
  // one pump ever reads stdin, and replies are matched by exact sequence.
  const waiting=new Map();
  let reading=false,failed=false;
  function failPipe(){
    failed=true;
    for(const item of waiting.values())item.reject(Error('invalid-switch-port'));
    waiting.clear();
  }
  async function pump(){
    if(reading)return;
    reading=true;
    try{
      while(waiting.size){
        const {value:m}=await input.next();
        need(shape(m,['seq','answer'])&&waiting.has(m.seq));
        const item=waiting.get(m.seq);
        waiting.delete(m.seq);item.resolve(m.answer);
      }
    }catch{failPipe();}
    finally{reading=false;}
  }
  const planning=kind=>['goal','sheetReady','sheetUpload','rowChoose','rowApprove','sheetCapture','sheetOCR'].includes(kind);
  async function ask(kind,data){
    need(!failed&&waiting.size<2&&(!waiting.size||[...waiting.values()].every(
      item=>planning(kind)!==planning(item.kind))));
    const seq=++serial;
    return new Promise((resolve,reject)=>{
      waiting.set(seq,{resolve,reject,kind});
      send({kind,seq,data}).then(pump,failPipe);
    });
  }
  const {value:c}=await input.next();
  const keys=['op','edgeTolerance','learnFromPeers','pixelLabels'];
  if(Object.hasOwn(c,'sheet')){
    need(shape(c.sheet,['columns','macOCR','reuseCells','reuseParts','parallelViews'])&&[null,'en-US','auto'].includes(c.sheet.macOCR));
    need(!c.sheet.parallelViews||c.macOCR);
    keys.push('sheet');
  }
  if(Object.hasOwn(c,'choiceMemory')){
    need(!c.alwaysAsk&&shape(c.choiceMemory,['storage','owner'])&&
      typeof c.choiceMemory.owner==='string'&&/^[0-9a-f]{64}$/.test(c.choiceMemory.owner));
    keys.push('choiceMemory');
  }
  if(Object.hasOwn(c,'alwaysAsk')){
    need(c.alwaysAsk===true&&c.sheet);
    keys.push('alwaysAsk');
  }
  if(Object.hasOwn(c,'deepseek')){
    need(c.deepseek===true&&c.allowUpload===true&&c.sheet);
    keys.push('deepseek','allowUpload');
  }
  if(Object.hasOwn(c,'macOCR')){
    need(c.pixelLabels===true&&['auto','en-US'].includes(c.macOCR));
    keys.push('macOCR');
  }
  need((shape(c,keys)||shape(c,[...keys,'memory']))&&
    typeof c.pixelLabels==='boolean'&&c.op==='open');
  let clean=true,verified=0;
  let teacher;
  if(c.deepseek){
    const {createScreenTeacher}=require('./screen-teacher.cjs');
    teacher=resources.teacher=createScreenTeacher(ask);
    process.on('SIGTERM',teacher.cancel);
    process.stdin.once('end',teacher.cancel);
  }
  const host={
    context:'private-worker',sessionKey:'one-process',guardedInput:true,reversibleSurface:true,
    capture:async()=>frame(await ask('capture',{})),
    async act(before,action,{commit}){
      // This commit permits writing a proposal to the private pipe ONLY.
      // Python separately pins the image, visit and dispatch deadline and
      // requires the real host's synchronous commit before actual input.
      need(commit()===true);
      return frame(await ask('propose',{action,version:before.version}));
    }
  };
  // Native OCR has an independent private pipe. Only in that mode can a
  // screenshot and a layout read overlap without racing Python callbacks.
  if(c.macOCR){
    resources.ocr=require('./macos/ocr-worker.cjs').createMacOCRWorker(
      c.macOCR==='en-US'?{language:'en-US'}:{});
    process.stdin.once('end',()=>{void resources.ocr.close();});
  }
  const scan=resources.ocr??(png=>ask('recognize',{png:png.toString('base64')}));
  const recognize=c.pixelLabels?require('./pixel-labels.cjs').createPixelLabels({recognize:scan}):scan;
  // This signal mirrors the lifetime of one pipe operation only. Python
  // owns the real reservation and checks it on every callback and commit.
  let reservation,generation,firstFrame;
  const {choiceStore,pilot,rows}=withSwitchStartup(enroll=>{
    const choiceStore=c.choiceMemory&&require('./choice-store.cjs').checkout(enroll(c.choiceMemory.storage),
      [c.choiceMemory.owner,c.sheet??null,!!c.deepseek,c.macOCR??null,c.pixelLabels,c.edgeTolerance,c.learnFromPeers]);
    const pilot=createSwitchPilot({host,pairedMarks:true,alwaysAsk:c.alwaysAsk,watchVisit:()=>visit,returnLease:()=>reservation,
      edgeTolerance:c.edgeTolerance,learnFromPeers:c.learnFromPeers,memory:enroll(c.memory),
      recognize,
      readState:teacher?teacher.state:({png,text})=>ask('readState',{png:png.toString('base64'),text}),
      permit:data=>ask('permit',data)});
    // Python owns the authoritative, revisioned source. Its callbacks see
    // only the table and the proposed goal, never the learner's rule or route.
    const callbacks={pilot,revision:()=>generation,
      decide:teacher?(task,opts)=>teacher.choose(firstFrame,task.instruction,opts):
        task=>ask('rowChoose',c.sheet?{rows:task.rows}:{}),
      approve:(task,goal)=>ask('rowApprove',c.sheet?{rows:task.rows,goal}:goal)};
    let rows;
    if(c.sheet){
      if(c.sheet.macOCR){
        resources.sheet=require('./macos/ocr-worker.cjs').createMacOCRWorker(
          c.sheet.macOCR==='en-US'?{language:'en-US'}:{});
        process.stdin.once('end',()=>{void resources.sheet.close();});
      }
      rows=require('./screen-rows.cjs').createScreenRows({...callbacks,
        columns:c.sheet.columns,reuseCells:c.sheet.reuseCells,reuseParts:c.sheet.reuseParts,retainChoices:true,choiceStore,
        parallelViews:c.sheet.parallelViews,
        capture:async()=>{
          const answer=await ask('sheetCapture',{});
          need(Number.isSafeInteger(generation)&&answer.version===generation);
          if(shape(answer,['unchanged','version'])){
            need(answer.unchanged===true&&firstFrame);
            return Buffer.from(firstFrame);
          }
          const shot=frame(answer);
          firstFrame??=Buffer.from(shot.png);
          return shot.png;
        },
        recognize:resources.sheet??(png=>ask('sheetOCR',{png:png.toString('base64')}))});
    }else rows=require('./row-habit.cjs').createRowLibrary(callbacks,choiceStore);
    return {choiceStore,pilot,rows};
  });
  await send({ready:true});
  while(true){
    const {value:m,done}=await input.next();
    if(done||m.op==='close')break;
    if(m.op==='remember'){
      need(shape(m,['op','visit'])&&m.visit===visit&&(c.memory!==undefined||choiceStore));
      if(choiceStore)need(clean&&verified>0);
      const result=c.memory!==undefined?pilot.saveAndClose():{saved:true};
      if(choiceStore)choiceStore.save();
      await send(result);
      return;
    }
    need(shape(m,['op','visit','request','reserved'])&&typeof m.reserved==='boolean'&&['set','prepare','planned','arrival','rows','sheetArrival'].includes(m.op)&&Number.isSafeInteger(m.visit)&&m.visit>=visit);
    need(!m.reserved||(m.visit>visit&&['set','planned','rows'].includes(m.op)&&(m.request.allowLocal===true||c.alwaysAsk)));
    if(choiceStore)need(['rows','sheetArrival'].includes(m.op));
    if(c.alwaysAsk)need(['rows','sheetArrival'].includes(m.op)&&
      m.request.reuseChoice===false&&m.request.allowLocal===false);
    if(teacher){
      need(['rows','sheetArrival'].includes(m.op));
      teacher.reset();
    }
    visit=m.visit;
    const control=m.reserved?new AbortController():undefined;
    reservation=control&&{visit,signal:control.signal};
    const prior=resources.ocr?.stats();
    let r;
    if(m.op==='rows'||m.op==='sheetArrival'){
      const queued=m.op==='sheetArrival';
      need(shape(m.request,[queued?'maxFrames':'task','reuseChoice','allowLocal','timeoutMs','dispatchWithinMs']));
      const {maxFrames,task:immediate,...options}=m.request;
      let task=immediate;
      if(queued){
        need(c.sheet&&typeof options.allowLocal==='boolean'&&typeof options.reuseChoice==='boolean');
        const start=performance.now();
        const ready=ask('sheetReady',{}).catch(()=>null);
        const observed=rows.beginVisit({maxFrames,readLayout:c.sheet.parallelViews&&(options.allowLocal||!!c.alwaysAsk),
          timeoutMs:Math.min(10000,options.timeoutMs)});
        // A failed observation must not keep an absent producer alive.
        task=await Promise.race([ready,observed.then(o=>['observed','empty'].includes(o.status)?ready:null)]);
        options.timeoutMs-=Math.ceil(performance.now()-start);
        options.dispatchWithinMs=Math.min(options.timeoutMs,options.dispatchWithinMs);
        if(!task||options.dispatchWithinMs<1){
          const leadIn=await rows.cancelVisit();
          r={status:leadIn.status==='inspect'?'inspect':'handoff',leadIn,route:'none',
            reason:leadIn.reason??(task?'dispatch-expired':'sheet-declined'),
            pendingHost:!!leadIn.pendingHost,dispatched:false};
        }
      }
      if(!r){
        generation=task.revision;
        try{
          if(c.sheet){
            need(shape(task,['instruction','revision','on']));
            r=await rows.run({...options,instruction:task.instruction,on:task.on});
          }else r=await rows.run(m.request);
        }finally{
          generation=undefined;
          firstFrame=undefined;
        }
      }
    }else if(m.op==='arrival'){
      need(shape(m.request,['maxFrames','earlyLayout','allowLocal','timeoutMs','dispatchWithinMs']));
      need(!m.request.earlyLayout||resources.ocr&&m.request.allowLocal===true);
      r=await onArrival(pilot,ask,m.request);
    }else if(m.op==='planned'){
      const {epoch,...request}=m.request;
      need(Number.isSafeInteger(epoch)&&epoch>=0);
      need(!request.earlyLayout||resources.ocr&&request.allowLocal===true&&request.overlap===true);
      // The Python owner checks this epoch live on each callback and
      // synchronously at commit. No task details cross the pipe.
      r=await pilot.runPlanned({...request,decide:()=>ask('goal',{}),revision:()=>epoch});
    }else r=m.op==='prepare'?await pilot.prepare(m.request):await pilot.run(m.request);
    control?.abort();
    reservation=undefined;
    // Distinguish pipe authorization from an actual input attempt.
    const {dispatch,dispatched,attempted,...info}=r;
    if(prior){
      const now=resources.ocr.stats();
      info.macOCR={completed:now.completed-prior.completed,starts:now.starts-prior.starts};
    }
    if(c.alwaysAsk){
      need(r.route!=='local'&&r.choice?.source!=='local');
      info.alwaysAsk=true;
    }
    if(teacher)info.harness=teacher.trace();
    const retire=failed||waiting.size>0||r.pendingHost||r.status==='inspect';
    if(choiceStore){
      if(!retire&&r.choice?.accepted&&r.choice.retained)verified++;
      else clean=false;
    }
    await send({result:info,proposed:dispatched,retire});
    if(retire)return;
  }
  rows.close();pilot.close();
}
if(require.main===module){
  const resources={};
  main(resources).catch(()=>{process.exitCode=1;}).finally(async()=>{
    resources.teacher?.cancel();
    process.stdin.destroy();
    await Promise.all([resources.ocr?.close(),resources.sheet?.close()]);
  });
}
