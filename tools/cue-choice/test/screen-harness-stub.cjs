'use strict';
// Test-only preload. Never launch a provider. The only real native reader
// allowed here is the repository's local Apple Vision OCR worker.
const cp=require('node:child_process'),fs=require('node:fs'),path=require('node:path');
const assert=require('node:assert/strict');
const log=process.env.REFLEX_TEST_LOG;
const replies=JSON.parse(process.env.REFLEX_TEST_REPLIES);
const note=x=>fs.appendFileSync(log,JSON.stringify(x)+'\n',{mode:0o600});
const spawn=cp.spawn;
cp.execFileSync=(bin,args)=>{
  assert.equal(path.basename(bin),'dsh');
  if(args[0]==='--version')return '0.0.0-test';
  assert.equal(args.at(-1),'--dump-config');
  note({type:'preflight'});
  return replies[0]==='profile-error'?'':fs.readFileSync(args[3],'utf8');
};
cp.spawn=(bin,args,opts)=>{
  if(bin==='/usr/bin/xcrun'){
    assert.equal(args[0],'swift');
    assert.equal(path.basename(args[1]),'local-ocr.swift');
    return spawn(bin,args,opts);
  }
  assert.equal(path.basename(bin),'dsh');
  assert.deepEqual(fs.readdirSync(opts.cwd),['screen.png']);
  const bytes=fs.readFileSync(path.join(opts.cwd,'screen.png'));
  const reply=replies.shift();
  assert.notEqual(reply,undefined);
  const lines=[{type:'session'},
    {type:'tool_call',callId:'one',tool:'read_image',input:{path:'screen.png'}},
    {type:'tool_result',callId:'one',status:'completed'},
    {type:'final',text:typeof reply==='string'?reply:JSON.stringify(reply)}].map(x=>JSON.stringify(x)).join('\n');
  const script=reply==='stall'?'setInterval(()=>{},1000)':
    'process.stdin.resume();process.stdin.on("end",()=>process.stdout.write('+JSON.stringify(lines)+'));';
  const child=spawn(process.execPath,['-e',script],opts);
  const end=child.stdin.end.bind(child.stdin);
  child.stdin.end=prompt=>{
    note({type:'request',pid:child.pid,view:opts.cwd,prompt,
      hash:require('node:crypto').createHash('sha256').update(bytes).digest('hex')});
    return end(prompt);
  };
  return child;
};
