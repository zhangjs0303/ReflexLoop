'use strict';
// Offline regression CLI. Each worker gets one fixture, a fresh Chromium
// and a private, short-lived directory. No persistent user files or API.
const {execFileSync}=require('node:child_process');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const assert=require('node:assert/strict');
const {practice,rounds}=require('./draft-practice.cjs');
const {openDraftMemory}=require('./playwright/index.cjs');
async function worker(directory,index,options){
  assert.ok(Number.isSafeInteger(index)&&index>=0&&index<rounds.length);
  const owner=openDraftMemory({directory,domain:'offline-restart-v1',retainEvidence:true});
  let success=false;
  try{
    const result=await practice({...options,examples:[rounds[index]],owner,discover:true,reopen:true});
    success=true;
    return {...result.entries[0],step:index+1,worker:process.pid};
  }finally{
    if(success)owner.saveAndClose();
    else owner.discardAndClose();
  }
}
function restart({ocr=false,forget=false,reuseChoice=true}={}){
  const started=performance.now(),entries=[];
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'draft-restart-'));
  try{
    for(const i of rounds.keys()){
      const line=execFileSync(process.execPath,[__filename,'--worker',directory,String(i),
        JSON.stringify({ocr,forget,reuseChoice})],{encoding:'utf8',timeout:60000,maxBuffer:65536});
      entries.push(JSON.parse(line));
    }
  }finally{fs.rmSync(directory,{recursive:true,force:true});}
  return {teacher:ocr?'apple-vision-script':'scripted',input:'DOM checkbox activation',forget,reuseChoice,
    calls:entries.reduce((n,x)=>n+x.calls,0),entries,totalMs:performance.now()-started};
}
if(require.main===module){
  const args=process.argv.slice(2);
  if(args[0]==='--worker'){
    worker(args[1],Number(args[2]),JSON.parse(args[3])).then(x=>console.log(JSON.stringify(x)))
      .catch(e=>{console.error(e.message);process.exitCode=1;});
  }else{
    assert.ok(args.every(x=>['--direct','--forget','--ocr','--trace'].includes(x)));
    const result=restart({ocr:args.includes('--ocr'),forget:args.includes('--forget'),reuseChoice:!args.includes('--direct')});
    if(args.includes('--trace'))console.log(JSON.stringify(result));
    else{
      console.log('One agent process and browser per step / '+result.teacher+' / offline');
      for(const e of result.entries)console.log(e.step,'pid',e.worker,e.memory.padEnd(7),e.source.padEnd(5),
        e.stage.padEnd(10),'row',e.selected,...(e.visual?['captures',e.visual.captures]:[]));
      console.log('Scripted decisions',result.calls,'/ including workers and storage',Math.round(result.totalMs)+' ms');
    }
  }
}
module.exports={restart};
