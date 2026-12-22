'use strict';
// Test-only Node entry point. Both DSH entry points are replaced BEFORE
// loading the production bridge. No installed provider or account is used.
const cp=require('node:child_process'),fs=require('node:fs'),path=require('node:path');
const assert=require('node:assert/strict');
const launch=cp.spawn;
const [log,mode,scripted]=process.argv.slice(2);
const answers=scripted?JSON.parse(scripted):['Item-0-1','Item-1-3','Item-2-0','Item-3-2','Item-5-1'];
const note=o=>fs.appendFileSync(log,JSON.stringify(o)+'\n',{mode:0o600});
let count=0;
cp.execFileSync=(bin,args)=>{
  assert.equal(path.basename(bin),'dsh');
  if(args[0]==='--version')return '0.0.0-test';
  assert.equal(args.at(-1),'--dump-config');
  note({type:'profile'});
  if(mode==='profile-error')return '';
  return fs.readFileSync(args[3],'utf8');
};
cp.spawn=(bin,args,opts)=>{
  assert.equal(path.basename(bin),'dsh');
  assert.deepEqual(fs.readdirSync(opts.cwd),['screen.png']);
  const bytes=fs.readFileSync(path.join(opts.cwd,'screen.png'));
  const label=answers[count++];
  const reply=mode==='bad'?{op:'click',x:3,y:4}:mode==='stop'?{op:'stop'}:{op:'select',text:label};
  const lines=[{type:'session'},
    {type:'tool_call',callId:'one',tool:'read_image',input:{path:'screen.png'}},
    {type:'tool_result',callId:'one',status:'completed'},
    {type:'final',text:JSON.stringify(reply)}].map(x=>JSON.stringify(x)).join('\n');
  const script=mode==='stall'?'setInterval(()=>{},1000)':
    'process.stdin.resume();process.stdin.on("end",()=>process.stdout.write('+JSON.stringify(lines)+'));';
  const child=launch(process.execPath,['-e',script],opts);
  const write=child.stdin.end.bind(child.stdin);
  child.stdin.end=prompt=>{
    note({type:'request',pid:child.pid,view:opts.cwd,prompt,
      hash:require('node:crypto').createHash('sha256').update(bytes).digest('hex')});
    return write(prompt);
  };
  return child;
};
require('../draft-port.cjs');
