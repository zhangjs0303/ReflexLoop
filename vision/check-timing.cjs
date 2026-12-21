'use strict';
// Read only the restricted timing schema. Never include user-supplied
// values, unexpected keys or file names in an error message.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {decode,summarize,maxBytes}=require('./timing-format.cjs');

function checkTiming(text,{walkthrough=false}={}){
  const rows=decode(text),s=summarize(rows);
  if(walkthrough){
    assert.equal(s.n,14);
    const local=[];
    for(const [i,row] of rows.entries()){
      assert.equal(row.status,'selected');
      assert.equal(row.outcomeChecks,1);
      if(row.route==='local')local.push(i+1);
    }
    assert.deepEqual(local,[10,11,12,14]);
    assert.deepEqual([s.decisions,s.reviews,s.localChecks],[10,10,4]);
  }
  const {n,elapsedMs,median,slow,peak,...details}=s;
  return {turns:n,activeMs:elapsedMs,medianDispatchMs:median,agentWaitMs:slow,...details};
}

function main([file,mode,output,...rest]){
  assert(file&&!rest.length&&(mode===undefined||mode==='--demo'));
  const stat=fs.statSync(file);
  assert(stat.isFile()&&stat.size>0&&stat.size<=maxBytes);
  const text=fs.readFileSync(file,'utf8');
  const result=checkTiming(text,{walkthrough:mode==='--demo'});
  if(output){
    const template=fs.readFileSync(join(__dirname,'report/timing.html'),'utf8');
    assert.equal(template.split('const sample=null;').length,2);
    // Re-serialize only validated rows of numbers, booleans and fixed enums.
    const sample=JSON.stringify(decode(text));
    assert(!/[<>&]/.test(sample));
    fs.writeFileSync(output,template.replace('const sample=null;','const sample='+sample+';'),{flag:'wx',mode:0o600});
  }
  console.log(JSON.stringify(result,null,2));
}
if(require.main===module){
  try{main(process.argv.slice(2));}catch{
    console.error('Cannot verify timing. Usage: node check-timing.cjs file.json [--demo [new.html]]');
    process.exitCode=1;
  }
}
module.exports={checkTiming};
