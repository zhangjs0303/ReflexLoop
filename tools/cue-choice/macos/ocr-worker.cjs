'use strict';

// Opt-in, single-flight local observer. Keep the Vision process alive,
// never its answers. Retire the entire channel on cancellation or bad I/O.
const {spawn}=require('node:child_process');
const {addAbortListener}=require('node:events');
const {performance}=require('node:perf_hooks');
const {isAbsolute,join}=require('node:path');
const failure=code=>Object.assign(new Error(code),{code});
function need(ok,code){if(!ok)throw failure(code);}
function onCancel(signal,cancel){
  // Node 20.0 through 20.4 lacked the disposable addAbortListener API.
  if(typeof addAbortListener==='function'){
    const listener=addAbortListener(signal,cancel);
    return ()=>listener[Symbol.dispose]();
  }
  signal.addEventListener('abort',cancel,{once:true});
  return ()=>signal.removeEventListener('abort',cancel);
}

function request(png,id){
  need(Buffer.isBuffer(png)&&png.length>=33&&png.length<=8388608,'bad-png');
  const bytes=Buffer.allocUnsafe(png.length+8);
  bytes.writeUInt32BE(id,0); bytes.writeUInt32BE(png.length,4);
  png.copy(bytes,8);
  const width=bytes.readUInt32BE(24),height=bytes.readUInt32BE(28);
  need(bytes.toString('hex',8,24)==='89504e470d0a1a0a0000000d49484452'&&
    width&&height&&width<=8192&&height<=8192&&width*height<=8388608,'bad-png');
  return {bytes,width,height};
}

function decode({body,width,height}){
  const frame=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body));
  need(frame?.width===width&&frame.height===height&&Array.isArray(frame.lines)&&
    Object.keys(frame).length===3,'ocr-protocol');
  for(const line of frame.lines){
    const {x,y,width:w,height:h,confidence:p,text}=line;
    need(Object.keys(line).length===6&&typeof text==='string'&&Number.isFinite(p)&&p>=0&&p<=1&&
      [x,y,w,h].every(Number.isInteger)&&x>=0&&y>=0&&w>0&&h>0&&x+w<=width&&y+h<=height,'ocr-protocol');
  }
  return frame;
}

function createMacOCRWorker({executable,timeoutMs=30000,language}={}){
  need(process.platform==='darwin'&&Number.isSafeInteger(timeoutMs)&&timeoutMs>0&&timeoutMs<=120000&&
    (executable===undefined||typeof executable==='string'&&isAbsolute(executable)&&!executable.includes('\0')),
    'bad-ocr-settings');
  need(language===undefined||language==='en-US','bad-ocr-language');
  const args=executable?['--worker']:['swift',join(__dirname,'local-ocr.swift'),'--worker'];
  if(language)args.push('--english');
  let session=null,closed=false,serial=0,starts=0,completed=0;
  const exiting=new Set();
  function finish(worker,error,frame){
    const job=worker.job;
    if(!job)return;
    worker.job=null;
    clearTimeout(job.timer);
    job.unsubscribe?.();
    if(error!==null)job.reject(error);
    else {completed++;job.resolve(frame);}
  }
  function retire(worker,error){
    if(worker!==session)return;
    session=null;
    finish(worker,error);
    const {child}=worker;
    child.stdin.destroy();
    child.stdout.destroy();
    if(child.pid&&child.exitCode===null&&child.signalCode===null){
      // xcrun may have launched a compiler child. The process group is
      // private to this worker (detached, never a shell or user's session).
      try{process.kill(-child.pid,'SIGKILL');}catch{child.kill('SIGKILL');}
    }
  }
  function receive(worker,chunk){
    if(worker!==session)return;
    const job=worker.job;
    try{
      need(job,'ocr-protocol');
      if(!job.body){
        const n=chunk.copy(job.header,job.offset);
        job.offset+=n;
        if(job.offset<8)return;
        const size=job.header.readUInt32BE(4);
        need(job.header.readUInt32BE(0)===job.id&&size>0&&size<=1048576,'ocr-protocol');
        job.body=Buffer.allocUnsafe(size);
        job.offset=0;
        chunk=chunk.subarray(n);
      }
      need(job.offset+chunk.length<=job.body.length,'ocr-protocol');
      job.offset+=chunk.copy(job.body,job.offset);
      if(job.offset!==job.body.length)return;
      const frame=decode(job);
      if(job.signal?.aborted)return job.cancel();
      if(performance.now()>=job.deadline)return retire(worker,failure('ocr-timeout'));
      finish(worker,null,frame);
    }catch{retire(worker,failure('ocr-protocol'));}
  }
  function launch(){
    let child;
    try{
      child=spawn(executable||'/usr/bin/xcrun',args,
        {stdio:['pipe','pipe','ignore'],detached:true,windowsHide:true});
    }catch{throw failure('ocr-unavailable');}
    const worker=session={child,job:null};
    starts++;
    const failed=()=>retire(worker,failure('ocr-unavailable'));
    for(const stream of [child,child.stdin,child.stdout])stream.on('error',failed);
    child.stdout.on('data',chunk=>receive(worker,chunk));
    child.stdout.once('end',failed);
    const done=new Promise(resolve=>child.once('close',()=>{failed();resolve();}));
    exiting.add(done); done.then(()=>exiting.delete(done));
    return worker;
  }
  async function recognize(png,{signal}={}){
    need(!closed,'ocr-closed');
    need(!session?.job,'ocr-busy');
    need(signal===undefined||signal instanceof AbortSignal,'bad-signal');
    signal?.throwIfAborted();
    const id=serial=serial===0xffffffff?1:serial+1;
    const {bytes,width,height}=request(png,id);
    const worker=session||launch();
    return new Promise((resolve,reject)=>{
      const cancel=()=>retire(worker,signal.reason??failure('ocr-aborted'));
      const timer=setTimeout(()=>retire(worker,failure('ocr-timeout')),timeoutMs);
      worker.job={id,width,height,resolve,reject,signal,cancel,timer,deadline:performance.now()+timeoutMs,
        header:Buffer.allocUnsafe(8),offset:0,body:null};
      if(signal)worker.job.unsubscribe=onCancel(signal,cancel);
      try{worker.child.stdin.write(bytes);}catch{retire(worker,failure('ocr-unavailable'));}
    });
  }
  recognize.stats=()=>({starts,completed,busy:!!session?.job,closed});
  recognize.close=async()=>{
    closed=true;
    if(session)retire(session,failure('ocr-closed'));
    await Promise.all(exiting);
  };
  return recognize;
}
module.exports={createMacOCRWorker};
