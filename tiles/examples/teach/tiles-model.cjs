'use strict';
// This adapter takes only an image from the dedicated game surface. It has
// no screen capture, pointer, file upload, or fallback API of its own.
const cp=require('node:child_process');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {PNG}=require('pngjs');
const {frame}=require('../visual-transfer/vision.cjs');
const {check,decide,message,hash}=require('../visual-transfer/harness.cjs');

const model='deepseek-flash';
const binary='/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh';
const patch=path.resolve(__dirname,'../visual-transfer/screen-only.yml');
const kept=['HOME','PATH','LANG','USER','LOGNAME','LC_CTYPE','SHELL'];
const failure=(code='MODEL_UNAVAILABLE')=>Object.assign(Error('Tile request unavailable.'),{
  code,name:code==='CANCELED'?'AbortError':'Error'
});
function need(ok){if(!ok)throw failure()}
function valid(action,n){
  return Array.isArray(action)&&action.length===4&&
    Array.from(action).every(v=>Number.isInteger(v)&&v>=1&&v<=n)&&
    Math.abs(action[0]-action[2])+Math.abs(action[1]-action[3])===1;
}

function validateProfile(){
  // The frozen benchmark checks the provider and core tools. Also reject
  // unexpected live tool providers and MCP clients in the product profile.
  const result=check();
  need(result.model===model&&result.provider==='deepseek-account'&&
    result.profile==='headless'&&/^[0-9.]+[-.a-z0-9]*$/i.test(result.version));
  const dump=cp.execFileSync(binary,['--profile','headless','--patch',patch,'--dump-config'],
    {cwd:os.tmpdir(),encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:5000,killSignal:'SIGKILL'});
  const sections=dump.split(/^- id: /m).slice(1);
  const active=sections.filter(x=>!/^  disabled: true$/m.test(x));
  const named=id=>active.filter(x=>x.startsWith(id+'\n'));
  const files=named('tool-fs');
  need(files.length===1&&/^    readImage: true$/m.test(files[0]));
  for(const key of ['read','write','edit','applyPatch'])
    need(files[0].split('\n').includes('    '+key+': false'));
  for(const entry of active){
    const key=entry.split('\n',1)[0];
    need(!entry.includes('dsh-mcp-client'));
    if(key.startsWith('tool-'))need(['tool-fs','tool-result-pruner','tool-registry-native'].includes(key));
    need(!['working-directory-context','agent-instructions','skill-filesystem','upstream-skills','session-title-llm'].includes(key));
  }
  need(result.patch===hash(fs.readFileSync(patch)));
  return {version:result.version,model};
}

function input(png,patterns){
  need(Buffer.isBuffer(png)&&png.length>=33&&png.length<=4*1024*1024&&
    png.readUInt32BE(16)===1000&&png.readUInt32BE(20)===850);
  // Drop ancillary chunks, trailing data and transparency before sending.
  const image=PNG.sync.read(png);
  for(let i=3;i<image.data.length;i+=4)need(image.data[i]===255);
  const clean=PNG.sync.write(image,{colorType:2,inputColorType:6});
  const {geometry:{n},lamp,colors}=frame(clean);
  need([7,8].includes(n)&&[0xdddddd,0x44eecc,0xff4985].includes(lamp)&&!colors.includes(0x242424));
  need(Array.isArray(patterns)&&patterns.length<=64);
  const examples=[];
  for(let i=0;i<patterns.length;i++){
    const entry=Object.getOwnPropertyDescriptor(patterns,i)?.value;
    need(entry&&typeof entry==='object'&&Reflect.ownKeys(entry).length===3);
    const row={};
    for(const key of ['d','p','q']){
      const vec=Object.getOwnPropertyDescriptor(entry,key)?.value;
      need(Array.isArray(vec)&&vec.length===2);
      row[key]=[0,1].map(k=>{
        const v=Object.getOwnPropertyDescriptor(vec,k)?.value;
        need(Number.isInteger(v)&&Math.abs(v)<=2);
        return v||0;
      });
    }
    const {d,p,q}=row;
    need(Math.abs(d[0])+Math.abs(d[1])===1);
    need(new Set([[0,0],d,p,q].map(v=>v.join(','))).size===4);
    need([0,1].some(k=>!p[k]&&!q[k]&&
      Math.max(0,p[1-k],q[1-k])-Math.min(0,p[1-k],q[1-k])===2));
    examples.push(row);
  }
  return {png:clean,examples,n};
}

async function work(job){
  const metadata=validateProfile();
  if(job.op==='preflight')return metadata;
  need(job.op==='single'&&process.connected);
  const {png,examples,n}=input(job.png,job.examples);
  need(process.connected);
  const {action,harness:h}=await decide(png,examples,60000);
  need(h.started&&h.exit===0&&h.reason==='OK'&&h.answer&&h.imageRead&&!h.imageError&&
    h.imageSha===hash(png)&&h.promptSha===hash(message(examples))&&
    h.tools.length===1&&h.tools[0]==='read_image'&&
    Number.isFinite(h.imageAtMs)&&Number.isFinite(h.finalMs)&&h.imageAtMs<=h.finalMs&&valid(action,n));
  return {action,model:metadata.model,version:metadata.version,
    imageSha:h.imageSha,promptSha:h.promptSha,tool:h.tools[0],imageRead:h.imageRead};
}

// One detached worker owns the CLI process group. Closing just the worker's
// IPC pipe would leave a live, potentially billable CLI in the background.
function launch(job,signal){
  if(signal.aborted)throw failure('CANCELED');
  if(process.platform==='win32')throw failure();
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'rl-tiles-'));
  return new Promise((resolve,reject)=>{
    let child,timer,reply,failed,closed=false;
    const kill=()=>{
      if(child?.pid&&!closed)try{process.kill(-child.pid,'SIGKILL')}catch{try{child.kill('SIGKILL')}catch{}}
    };
    const stop=code=>{failed??=code;kill()};
    const abort=()=>stop('CANCELED');
    function finish(exit){
      if(closed)return;
      kill();closed=true;
      clearTimeout(timer);signal.removeEventListener('abort',abort);
      try{fs.rmSync(root,{recursive:true,force:true})}catch{failed??='MODEL_UNAVAILABLE'}
      if(signal.aborted)return reject(failure('CANCELED'));
      if(failed||exit!==0||!reply)return reject(failure(failed));
      resolve(reply);
    }
    try{
      fs.chmodSync(root,0o700);
      const env=Object.fromEntries(kept.filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
      child=cp.fork(__filename,['--single-worker'],{detached:true,windowsHide:true,
        execArgv:[],env:{...env,TMPDIR:root},cwd:root,serialization:'advanced',
        stdio:['ignore','ignore','ignore','ipc']});
      child.once('close',finish);
      child.once('error',()=>stop('MODEL_UNAVAILABLE'));
      child.on('message',value=>{
        if(reply||failed)return stop('MODEL_UNAVAILABLE');
        if(job.op==='preflight'&&value?.model===model&&typeof value.version==='string'&&
          /^[0-9.]+[-.a-z0-9]*$/i.test(value.version))reply={version:value.version,model};
        else if(job.op==='single'&&valid(value?.action,job.n)&&value.model===model&&
          typeof value.version==='string'&&/^[0-9.]+[-.a-z0-9]*$/i.test(value.version)&&
          value.tool==='read_image'&&value.imageRead===true&&value.imageSha===hash(job.png)&&
          value.promptSha===hash(message(job.examples)))reply={
            action:Array.from(value.action),model,version:value.version,tool:value.tool,
            imageRead:true,imageSha:value.imageSha,promptSha:value.promptSha};
        else stop('MODEL_UNAVAILABLE');
      });
      timer=setTimeout(()=>stop('TIMEOUT'),job.op==='preflight'?12000:72000);
      signal.addEventListener('abort',abort,{once:true});
      if(signal.aborted)return abort();
      child.send(job,err=>{if(err)stop('MODEL_UNAVAILABLE')});
    }catch{if(child)stop('MODEL_UNAVAILABLE');else finish(1)}
  });
}

async function checkModel(){
  try{return await launch({op:'preflight'},new AbortController().signal)}
  catch{throw failure()}
}
async function decideOne(png,patterns,signal,onVerified){
  try{
    need(signal instanceof AbortSignal);
    if(signal.aborted)throw failure('CANCELED');
    const request=input(png,patterns);
    const result=await launch({op:'single',...request},signal);
    const {action}=result;
    need(!signal.aborted&&valid(action,request.n));
    onVerified?.({...result,action:action.slice()});
    return action;
  }catch(err){
    if(signal instanceof AbortSignal&&signal.aborted)throw failure('CANCELED');
    throw failure(err?.code==='TIMEOUT'?'TIMEOUT':'MODEL_UNAVAILABLE');
  }
}
if(require.main===module){
  if(process.argv[2]!=='--single-worker'||!process.send)process.exitCode=1;
  else{
    const orphan=()=>{try{process.kill(-process.pid,'SIGKILL')}catch{process.exit(1)}};
    process.once('disconnect',orphan);
    process.once('message',async job=>{
      try{
        const reply=await work(job);
        process.send(reply,err=>{
          process.off('disconnect',orphan);
          process.exit(err?1:0);
        });
      }catch{process.exit(1)}
    });
  }
}
module.exports={checkModel,decideOne};
