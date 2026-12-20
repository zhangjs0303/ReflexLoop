'use strict';
// The test fixture replaces both CLI entry points before loading the worker.
// It never runs a user-installed model or reads a real board or account.
const cp=require('node:child_process');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {PNG}=require('pngjs');

function installSyntheticCli(mode){
  const spawn=cp.spawn;
  cp.execFileSync=(file,args)=>{
    assert.equal(path.basename(file),'dsh');
    if(args[0]==='--version')return '0.0.0-fixture';
    assert(args.includes('--dump-config'));
    const patch=fs.readFileSync(args[args.indexOf('--patch')+1],'utf8');
    return patch+(mode==='extra'?"- id: tool-extra\n  disabled: false\n":'');
  };
  cp.spawn=(file,args,options)=>{
    assert.equal(path.basename(file),'dsh');
    assert.notEqual(mode,'preflight');
    assert(args.includes('--json')&&args.includes('read-only')&&args.includes('never'));
    assert.deepEqual(fs.readdirSync(options.cwd),['board.png']);
    assert.equal(path.dirname(options.cwd),process.env.TMPDIR);
    assert.equal(fs.statSync(process.env.TMPDIR).mode&0o777,0o700);
    assert.equal(options.env.PERSONAL_FIXTURE,undefined);
    assert.equal(options.env.MOCK_TILES_CLI,undefined);
    const bytes=fs.readFileSync(path.join(options.cwd,'board.png'));
    assert.equal(bytes.includes(Buffer.from('sample-private-data')),false);
    const child=spawn(process.execPath,['-e',String(fakeCli).replace(/^function fakeCli\(mode\)/,'(function(mode)')+
      ')('+JSON.stringify(mode)+')'],options);
    // Test-only extra pipe to tell the parent an actual grandchild exists.
    if(mode==='wait')fs.writeSync(4,String(child.pid));
    return child;
  };
}
function fakeCli(mode){
  let input='';
  process.stdin.on('data',buf=>{input+=buf});
  process.stdin.on('end',()=>{
    if(!input.includes('board.png')||input.includes('sample-private-data'))return process.exit(1);
    if(mode==='pattern'&&!input.includes('"donor":[-1,0],"others":[[0,-1],[0,-2]]'))return process.exit(1);
    if(mode==='wait')return setInterval(()=>{},5000);
    const emit=x=>console.log(JSON.stringify(x));
    emit({type:'session'});
    if(mode!=='skipped'){
      emit({type:'tool_call',tool:'read_image',input:{path:mode==='foreign'?'other.png':'board.png'},callId:'i'});
      emit({type:'tool_result',status:mode==='failed'?'error':'completed',callId:'i'});
    }
    const action=mode==='far'?['B6','D6']:mode==='edge'?['H5','H6']:['B6','C6'];
    emit({type:'final',text:JSON.stringify({from:action[0],to:action[1]})});
    if(mode==='exit'){
      console.error('sample-private-data');
      process.exitCode=3;
    }
  });
}
if(process.send&&process.env.MOCK_TILES_CLI){
  installSyntheticCli(process.env.MOCK_TILES_CLI);
}else{
  const {test}=require('node:test');
  const {checkModel,decideOne}=require('../examples/teach/tiles-model.cjs');
  function board(){
    const pic=new PNG({width:1000,height:850});
    pic.data.fill(255);
    function square(x,y,w,color){
      for(let j=0;j<w;j++)for(let i=0;i<w;i++)
        pic.data.writeUIntBE(color,4*((y+j)*1000+x+i),3);
    }
    square(30,30,20,0xdddddd);
    for(let y=0;y<7;y++)for(let x=0;x<7;x++){
      square(194+88*x,142+88*y,84,0x242424);
      square(231+88*x,179+88*y,11,0x123456+(x+3*y)%5);
    }
    return PNG.sync.write(pic);
  }
  const png=board();
  const sample={d:[-1,0],p:[0,-1],q:[0,-2]};
  const original=cp.fork;
  function mock(t){
    let bridge;
    const hosts=[];
    t.mock.method(cp,'fork',(file,args,opts)=>{
      assert.equal(path.basename(file),'tiles-model.cjs');
      assert.deepEqual(args,['--single-worker']);
      assert.deepEqual(opts.execArgv,[]);assert(opts.detached);
      assert.deepEqual(opts.stdio,['ignore','ignore','ignore','ipc']);
      assert.equal(process.cwd()===opts.cwd,false);
      assert.equal(typeof bridge?.mode,'string');
      const child=original(file,args,{...opts,execArgv:['--require',__filename],
        stdio:[...opts.stdio,'pipe'],env:{...opts.env,MOCK_TILES_CLI:bridge.mode}});
      hosts.push(opts.cwd);
      child.stdio[4].once('data',buf=>bridge.start(Number(buf.toString())));
      return child;
    });
    t.after(()=>{for(const dir of hosts)assert(!fs.existsSync(dir))});
    return mode=>{
      let start;
      const running=new Promise(resolve=>{start=resolve});
      bridge={mode,start};
      return running;
    };
  }
  const unavailable=e=>e.code==='MODEL_UNAVAILABLE'&&e.message==='Tile request unavailable.';
  test('preflight returns two public fields and does not start a task',async t=>{
    const mode=mock(t);
    mode('preflight');
    assert.deepEqual(await checkModel(),{version:'0.0.0-fixture',model:'deepseek-flash'});
    mode('extra');await assert.rejects(checkModel(),unavailable);
  });
  test('a fresh image and optional relative offsets produce one bounded action',async t=>{
    const mode=mock(t);
    mode('clean');
    let receipt;
    assert.deepEqual(await decideOne(png,[],new AbortController().signal,r=>{receipt=r;r.action.fill(0)}),[2,6,3,6]);
    assert.deepEqual(Object.keys(receipt).sort(),['action','imageRead','imageSha','model','promptSha','tool','version']);
    assert.equal(receipt.tool,'read_image');assert(receipt.imageRead);
    assert.match(receipt.imageSha,/^[0-9a-f]{64}$/);assert.match(receipt.promptSha,/^[0-9a-f]{64}$/);
    mode('pattern');
    assert.deepEqual(await decideOne(png,[sample],new AbortController().signal),[2,6,3,6]);
  });
  test('malformed images, extra fields, indirect input and stale requests never launch',async t=>{
    let count=0;
    t.mock.method(cp,'fork',()=>{count++;throw Error()});
    const signal=new AbortController().signal;
    await assert.rejects(decideOne(Buffer.alloc(32),[],signal),unavailable);
    await assert.rejects(decideOne(Buffer.concat([png,Buffer.from('sample-private-data')]),[],signal),unavailable);
    await assert.rejects(decideOne(png,[{...sample,seed:1}],signal),unavailable);
    await assert.rejects(decideOne(png,[{...sample,get p(){count++;return [1,0]}}],signal),unavailable);
    await assert.rejects(decideOne(png,[{...sample,q:[0,-3]}],signal),unavailable);
    await assert.rejects(decideOne(png,[],AbortSignal.abort('sample-private-data')),{name:'AbortError',code:'CANCELED'});
    assert.equal(count,0);
  });
  test('missing or failed image, different file, failed exit and invalid moves are refused',async t=>{
    const mode=mock(t);
    for(const name of ['skipped','failed','foreign','exit','far','edge']){
      mode(name);await assert.rejects(decideOne(png,[],new AbortController().signal),unavailable);
    }
  });
  test('cancel stops the running synthetic CLI as well as its worker',{timeout:10000},async t=>{
    const mode=mock(t),started=mode('wait');
    const controller=new AbortController();
    const task=decideOne(png,[],controller.signal);
    const pid=await Promise.race([started,task.then(()=>{throw Error('No synthetic child')})]);
    assert(pid>1);process.kill(pid,0);
    controller.abort('sample-private-data');
    await assert.rejects(task,{name:'AbortError',code:'CANCELED'});
    for(let i=0;i<100;++i){
      try{process.kill(pid,0)}catch(e){assert.equal(e.code,'ESRCH');return}
      await new Promise(r=>setTimeout(r,10));
    }
    assert.fail('The isolated synthetic CLI was not terminated');
  });
}
