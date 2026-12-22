'use strict';
// Headless, local, isolated sandbox. Neither a model client nor a server.
// The native checkbox reader is deliberately identified as a test double.
const assert=require('node:assert/strict');
const {performance}=require('node:perf_hooks');
const fs=require('node:fs'),path=require('node:path');
const {textKey}=require('./switch-map.cjs');
const demo=Object.freeze([
  ['A',0,true],['A',3,true],['A',1,true],
  ['B',1,true],['B',0,true],['C',1,false],['C',0,true],
  ['C',2,true,'show'],['C',3,true,'hide'],['B',2,true],['A',2,false]
]);
const help=`ReflexLoop · local settings sandbox
  node tools/cue-choice/practice.cjs
  node tools/cue-choice/practice.cjs --save NEW_DIRECTORY
  node tools/cue-choice/practice.cjs --locked-returns [--pixels] [--trace]
  node tools/cue-choice/practice.cjs --pixels [--interactive]    (macOS Vision)
  node tools/cue-choice/practice.cjs --interactive
  node tools/cue-choice/practice.cjs --interactive --memory EXISTING_PRIVATE_DIRECTORY
    Type remember to save the two small indicator crops and exit.
    Normal quit consumes any checked-out memory without saving.
  node tools/cue-choice/practice.cjs --interactive --labels panel-names.json
  node tools/cue-choice/practice.cjs --stdio
No model, account, remote page, or desktop permissions. Requires Playwright and Chromium.`;
function validateNames(names){
  assert.ok(Array.isArray(names)&&names.length===3);
  for(const [i,list] of names.entries()){
    assert.equal(list.length,[4,3,4][i]);
    for(const label of list)assert.ok(textKey(label).length<=16);
    assert.equal(new Set(list.map(s=>textKey(s).toLowerCase())).size,list.length);
  }
}
async function createPractice({names,edgeTolerance=true,learnFromPeers=true,save,pixels=false,memoryDir,lockedReturns=false}={}){
  const {openSettings,defaults}=require('./settings-fixture.cjs');
  names??=defaults.map(panel=>panel.map(row=>row[0]));
  validateNames(names);
  if(save!==undefined){
    assert.ok(typeof save==='string'&&save.trim());
    fs.mkdirSync(save,{mode:0o700});
  }
  const config=names.map((panel,i)=>panel.map((text,j)=>[text,defaults[i][j][1]]));
  assert.equal(typeof pixels,'boolean');assert.equal(typeof lockedReturns,'boolean');
  const ocr=pixels?require('./macos/ocr-worker.cjs').createMacOCRWorker():null;
  const app=await openSettings(config);
  let reads=0,steps=0,locked=false,stopped=false;
  let pilot;
  try{
    const memory=memoryDir===undefined?undefined:{directory:path.resolve(memoryDir),
      domain:'offline-switch-practice-v1',retainCrops:true};
    pilot=app.connect({lockedReturns,edgeTolerance,learnFromPeers,memory,pixelOCR:ocr??undefined,readState:async(...args)=>{
      reads++;return app.nativeReader(...args);
    }});
  }catch(e){await ocr?.close();await app.close();throw e;}
  const log=[];
  async function snapshot(suffix){
    if(!save)return;
    const file=String(steps).padStart(2,'0')+'-'+suffix+'.png';
    const png=await app.page.screenshot({type:'png',scale:'css'});
    fs.writeFileSync(path.join(save,file),png,{flag:'wx',mode:0o600});
    return file;
  }
  async function prepare(request){
    if(locked||stopped)throw Error('sandbox-unavailable');
    assert.deepEqual(Object.keys(request).sort(),['op','panel']);
    const {panel,op}=request;
    assert.ok(op==='prepare'&&['A','B','C'].includes(panel));
    locked=true;
    try{
      const start=performance.now(),index='ABC'.indexOf(panel);
      const scans=ocr?.stats().completed??0,n=reads;
      if((await app.read()).index!==index)await app.show(index);
      const before=await app.read();
      const result=await pilot.prepare({maxAgeMs:10000});
      const after=await app.read();
      if(n!==reads||before.events.length!==after.events.length||result.dispatched||
          result.status==='inspect'||result.pendingHost)stopped=true;
      const entry={op,panel,afterStep:steps,teacherReads:reads-n,
        ocrCalls:(ocr?.stats().completed??0)-scans,events:after.events.slice(before.events.length),
        elapsedMs:performance.now()-start,result};
      if(save)fs.appendFileSync(path.join(save,'preparations.jsonl'),JSON.stringify(entry)+'\n',{mode:0o600});
      return entry;
    }finally{locked=false;}
  }
  async function run({panel,text,on,notice}){
    if(locked||stopped)throw Error('sandbox-unavailable');
    assert.equal(typeof on,'boolean');
    assert.ok(['A','B','C'].includes(panel)&&[undefined,'show','hide'].includes(notice));
    textKey(text);
    locked=true;
    try{
      const received=performance.now(),index='ABC'.indexOf(panel);
      if((await app.read()).index!==index)await app.show(index);
      if(notice)await app.notice(notice==='show');
      const scans=ocr?.stats().completed??0;
      const before=await app.read(),n=reads,at=before.events.length;
      steps++;
      const setupMs=performance.now()-received;
      const first=await snapshot('before');
      const start=performance.now();
      const r=await pilot.run({text,on,allowLocal:true});
      const after=await app.read(),elapsedMs=performance.now()-start;
      const events=after.events.slice(at);
      const last=await snapshot('after');
      const wanted=before.rows.find(row=>row.text===text);
      const expected=before.blocked||!wanted?'handoff':wanted.on===on?'already':'changed';
      const accepted=r.status==='changed'||r.status==='already';
      const untouched=before.rows.every((row,i)=>row.on===after.rows[i].on);
      const correct=expected===r.status&&events.length===Number(expected==='changed')&&
        events.every(e=>e.trusted&&e.text===text)&&before.rows.every((row,i)=>
          after.rows[i].text===row.text&&after.rows[i].on===(expected==='changed'&&row.text===text?on:row.on));
      if(r.status==='inspect'||(accepted&&!correct)||(!accepted&&(!untouched||events.length)))stopped=true;
      const entry={step:steps,panel,text,on,notice,first,last,expected,correct,
        teacherReads:reads-n,locator:pixels?'pixel-ocr':'web',ocrCalls:(ocr?.stats().completed??0)-scans,elapsedMs,setupMs,requestMs:setupMs+elapsedMs,events,before:before.rows.map(a=>a.on),
        after:after.rows.map(a=>a.on),result:r};
      log.push(entry);
      if(save)fs.appendFileSync(path.join(save,'steps.jsonl'),JSON.stringify(entry)+'\n',
        {flag:steps===1?'wx':'a',mode:0o600});
      return entry;
    }finally{locked=false;}
  }
  async function close(){
    stopped=true;
    try{pilot.close();}finally{try{await ocr?.close();}finally{await app.close();}}
  }
  async function preview(panel,notice){
    if(locked||stopped)throw Error('sandbox-unavailable');
    assert.ok(['A','B','C'].includes(panel)&&[undefined,true,false].includes(notice));
    locked=true;
    try{
      const index='ABC'.indexOf(panel);
      if((await app.read()).index!==index)await app.show(index);
      if(notice!==undefined)await app.notice(notice);
      const png=await app.page.screenshot({type:'png',scale:'css'});
      return {png:png.toString('base64'),blocked:(await app.read()).blocked};
    }finally{locked=false;}
  }
  function remember(){
    if(stopped||locked||memoryDir===undefined)throw Error('memory-unavailable');
    stopped=true;return pilot.saveAndClose();
  }
  return {names,run,prepare,remember,close,log,preview,counts:pilot.counts};
}
function describe(e){
  const r=e.result;
  if(e.op==='prepare')return ['PREPARE',e.panel,r.status,Math.round(e.elapsedMs)+' ms',
    'reads='+e.teacherReads,'ocr='+e.ocrCalls,'clicks='+e.events.length,r.reason||''].join('  ');
  return [String(e.step).padStart(2,'0'),e.panel,(e.text+' '+(e.on?'on':'off')).padEnd(15),
    r.route.padEnd(6),r.stage.padEnd(10),r.status.padEnd(8),String(Math.round(e.elapsedMs)).padStart(5)+' ms',
    'incl-nav='+Math.round(e.requestMs)+'ms','reads='+e.teacherReads,'ocr='+e.ocrCalls,'clicks='+e.events.length,r.reason||r.watch?.mode||'',e.correct?'OK':'CHECK'].join('  ');
}
async function main(args){
  if(args.includes('--help'))return console.log(help);
  const pop=name=>{
    const i=args.indexOf(name);if(i<0)return;
    assert.ok(args[i+1]&&!args[i+1].startsWith('--'));return args.splice(i,2)[1];
  };
  const save=pop('--save'),file=pop('--labels'),memoryDir=pop('--memory');
  const trace=args.includes('--trace');
  if(trace)args.splice(args.indexOf('--trace'),1);
  const lockedReturns=args.includes('--locked-returns');
  if(lockedReturns)args.splice(args.indexOf('--locked-returns'),1);
  const pixels=args.includes('--pixels');
  if(pixels)args.splice(args.indexOf('--pixels'),1);
  const locator=pixels?'local screenshot OCR':'visible HTML labels';
  const names=file?JSON.parse(fs.readFileSync(file,'utf8')):undefined;
  const stream=args[0]==='--stdio',interactive=args[0]==='--interactive';
  if(args.length>Number(stream||interactive))throw Error(help);
  if(trace&&(interactive||stream))throw Error(help);
  if(memoryDir&&!stream&&!interactive)throw Error(help);
  const session=await createPractice({save,names,pixels,memoryDir,lockedReturns});
  try{
    if(stream||interactive){
      const rl=require('node:readline').createInterface({input:process.stdin,crlfDelay:Infinity,terminal:false});
      const print=v=>console.log(JSON.stringify(v));
      if(stream)print({ready:true,locator,reader:'native-test-double',labels:session.names,
        ...(memoryDir?{stage:session.counts().stage}:{})});
      else{
        if(memoryDir)console.log('Memory:',session.counts().stage,
          '/ remember saves and exits. Quit discards checked-out memory.');
        console.log(locator);console.log('Offline sandbox. Each command is a fresh request. The teacher uses native checkbox state.');
        for(const [i,panel] of session.names.entries())console.log('ABC'[i],panel.join(' / '));
        console.log('Enter PANEL LABEL on|off [show|hide], prepare PANEL or quit. Example with default labels: A API on');
      }
      try{
        for await(const line of rl){
          if(line==='quit')break;
          if(line.length>4096){if(stream)print({error:'line-too-long'});else console.log('Input too long');continue;}
          let request;
          try{
            if(stream)request=JSON.parse(line);
            else if(line.trim()==='remember')request={op:'remember'};
            else if(/^prepare [ABC]$/.test(line.trim()))request={op:'prepare',panel:line.trim().at(-1)};
            else{
              const m=/^([ABC]) (.+?) (on|off)(?: (show|hide))?$/.exec(line.trim());
              if(!m)throw Error('syntax');
              request={panel:m[1],text:m[2],on:m[3]==='on',notice:m[4]};
            }
            if(request.op==='remember'){
              assert.deepEqual(Object.keys(request),['op']);
              const result=session.remember();
              if(stream)print(result);else console.log('Saved indicator crops. No label or position was saved.');
              break;
            }
            if(Object.hasOwn(request,'op')&&request.op!=='prepare')throw Error('unknown operation');
            const r=request.op==='prepare'?await session.prepare(request):await session.run(request);
            if(stream)print(r);else console.log(describe(r));
            if(r.result.status==='inspect'||r.result.pendingHost||(!r.correct&&r.events.length))break;
          }catch{
            if(request?.op==='remember'){
              process.exitCode=1;
              if(stream)print({error:'memory-save-failed'});
              else console.log('Unable to confirm save. Check --memory, ownership and active stage.');
              break;
            }
            if(stream)print({error:'invalid-or-failed-request'});else console.log('Check the request or restart the sandbox.');
            break;
          }
        }
      }finally{rl.close();}
    }else{
      if(!trace)console.log('Headless Chromium  /  '+locator+'  /  native checkbox teacher  /  0 model calls');
      let complete=true;
      for(const [panel,i,on,notice] of demo){
        const text=session.names['ABC'.indexOf(panel)][i];
        const e=await session.run({panel,text,on,notice});if(!trace)console.log(describe(e));
        if(!e.correct||e.result.route!==(e.step<=3?'agent':notice==='show'?'none':'local')){
          complete=false;break;
        }
      }
      console.log(JSON.stringify({complete,teacher:'native-test-double',...session.counts(),
        ...(trace?{locator,lockedReturns,steps:session.log}:{})}));
      if(!complete)process.exitCode=1;
    }
  }finally{await session.close();}
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{
  console.error(e.code||e.message);process.exitCode=1;
});
module.exports={createPractice,demo};
