'use strict';
// macOS entry point. One disposable, isolated DSH CLI session per owner
// request. No persistent registration and no fallback to a different model.
const {spawn,execFileSync}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path');
const {setTimeout:sleep}=require('node:timers/promises');
const {handoff,toolPrefix,failure}=require('../../src/sheet-session.cjs');
const {openSheet}=require('./sheet-server.cjs');
const binary='/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh';
const relay=path.join(__dirname,'sheet-relay.cjs');
const env=()=>Object.fromEntries(['HOME','PATH','TMPDIR','LANG','USER','LOGNAME','LC_CTYPE','SHELL']
  .filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
const disabled=['working-directory-context','agent-instructions','skill-filesystem','upstream-skills',
  'session-title-llm','tool-fs','tool-fs-search','tool-bash','tool-pwsh','tool-jobs','tool-web',
  'tool-workflow','tool-agent-team','tool-subagent','tool-subagent-fork','tool-subagent-control',
  'tool-goal','tool-skill','tool-plugin-manager','tool-todo'];
const prompt=[
  'The owner explicitly requested a single activation of the offered local draft operation.',
  'Call '+toolPrefix+'status with {} exactly once. If and only if status is offered,',
  'call '+toolPrefix+'arm exactly once with the returned offerId. Wait for its result.',
  'If that result is armed reply exactly ARMED. Otherwise reply STOP. Use no other tools.'
].join(' ');
function overlay(base,socket){
  const plain=JSON.stringify;
  return disabled.map(id=>'- id: '+id+'\n  disabled: true\n').join('')+
    ['credentials','authorization','deepseek-account'].map(id=>'- id: '+id+'\n  disabled: false\n').join('')+
    '- id: agent-default-model\n  config:\n    provider: deepseek-account\n    model: deepseek-flash\n'+
    '- id: session-persistence-jsonl\n  config:\n    root: '+plain(path.join(base,'sessions'))+'\n'+
    '- insert:\n    - id: reflex-sheet\n      name: \'@deepseek-ai/dsh-mcp-client\'\n      config:\n'+
    '        serverName: reflexloop\n        transport: stdio\n        command: '+plain(process.execPath)+'\n'+
    '        args: '+plain([relay,socket])+'\n        env: {}\n        failOnStartupError: true\n'+
    '        toolLoading: eager\n        startupTimeoutMs: 7000\n        reconnect:\n          enabled: false\n';
}
function checkConfig(config){
  const sections=config.split(/^- id: /m).slice(1);
  const entry=k=>sections.filter(s=>s.startsWith(k+'\n'));
  const off=s=>/^  disabled: true$/m.test(s);
  const only=k=>entry(k).length===1&&entry(k)[0];
  const one=only('reflex-sheet'),model=only('agent-default-model');
  if(!one||off(one)||!one.includes('@deepseek-ai/dsh-mcp-client')||
    !one.includes('serverName: reflexloop')||!one.includes('transport: stdio')||
    !one.includes('sheet-relay.cjs')||!one.includes('failOnStartupError: true')||
    !model||!/^    provider: deepseek-account$/m.test(model)||!/^    model: deepseek-flash$/m.test(model)||
    disabled.some(k=>!only(k)||!off(only(k)))||
    sections.some(s=>s!==one&&!off(s)&&(/^(tool-(?!(?:result-pruner|registry-native)\n))/.test(s)||s.includes('dsh-mcp-client'))))
    throw failure('ISOLATION');
}
async function withProfile(socket,fn){
  const base=fs.mkdtempSync('/tmp/rl-dsh-');
  try{
    fs.chmodSync(base,0o700);
    const cwd=path.join(base,'blank'),patch=path.join(base,'local.yml');
    fs.mkdirSync(cwd,{mode:0o700});
    fs.writeFileSync(patch,overlay(base,socket),{flag:'wx',mode:0o600});
    const args=['--profile','headless','--patch',patch];
    const opts={env:env(),cwd,encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:6000,killSignal:'SIGKILL'};
    let version,config;
    try{
      version=execFileSync(binary,['--version'],opts).trim();
      config=execFileSync(binary,[...args,'--dump-config'],opts);
    }catch{throw failure('CLI_CONFIG')}
    if(!/^[0-9.]+[-.a-z0-9]*$/i.test(version))throw failure('VERSION');
    checkConfig(config);
    if(fs.readdirSync(cwd).length)throw failure('DIRECTORY');
    return await fn({args,cwd,version});
  }finally{fs.rmSync(base,{recursive:true,force:true})}
}

async function run(socket,accept,signal){
  return withProfile(socket,async({args,cwd,version})=>{
    signal.throwIfAborted();
    const child=spawn(binary,[...args,'--permission-mode','read-only','--approval-policy','never','--json','-'],
      {env:env(),cwd,stdio:['pipe','pipe','pipe'],detached:true,windowsHide:true});
    let problem,buffer='',bytes=0,tag='CLI_EXIT';
    const kill=()=>{if(child.pid)try{process.kill(-child.pid,'SIGKILL')}catch{}};
    const fail=err=>{problem??=err;kill()};
    const end=new Promise((resolve,reject)=>{
      child.once('error',()=>reject(failure('CLI_START')));
      child.once('close',code=>resolve(code));
    });
    signal.addEventListener('abort',kill,{once:true});
    child.stdin.on('error',()=>{});
    child.stdin.end(prompt);
    child.stderr.on('data',b=>{
      const msg=b.toString();
      if(/unauthorized|credentials|log.in|authentication|401/i.test(msg))tag='ACCOUNT';
      else if(/spawn|mcp|transport/i.test(msg))tag='MCP_START';
      else if(/approval|permission/i.test(msg))tag='PERMISSION';
    });
    child.stdout.setEncoding('utf8');
    const ingest=line=>{
      if(!line.trim()||problem)return;
      try{accept(JSON.parse(line))}catch(err){fail(err instanceof SyntaxError?failure('NON_JSON'):err)}
    };
    child.stdout.on('data',s=>{
      if((bytes+=s.length)>1024*1024)return fail(failure('OVERFLOW'));
      const lines=(buffer+s).split('\n');buffer=lines.pop();
      for(const line of lines)ingest(line);
    });
    try{
      const code=await end;
      signal.throwIfAborted();
      ingest(buffer);
      if(problem)throw problem;
      if(code!==0)throw failure(tag);
      return {version};
    }finally{signal.removeEventListener('abort',kill);kill()}
  });
}
const metadata=version=>({version,provider:'deepseek-account',model:'deepseek-flash',profile:'headless'});
const preflight=()=>withProfile('/tmp/rl-sheet-000000/control.sock',async({version})=>metadata(version));
// This optional hook only sees the built-in example in a private,
// short-lived browser. No capture hooks exist on the owner window.
async function verify({snapshot}={}){
  const ui=await openSheet(),{page:p,host}=ui;
  const check=x=>{if(!x)throw failure('DRAFT_MISMATCH')};
  const click=selector=>p.locator(selector).click({timeout:4000});
  async function inspect(filled){
    const received=await p.locator('#grid button[data-c="3"]').allTextContents();
    check(JSON.stringify(received)===JSON.stringify(['西安',filled?'西安':'','上海',filled?'上海':'',filled?'上海':'','合肥','南京','']));
    check(await p.textContent('#written')===(filled?'3':'0'));
    check(await p.textContent('#held')===(filled?'1':'0'));
  }
  try{
    for(const i of [0,1])await click('#grid button[data-r="'+i+'"][data-c="1"]');
    await click('#teach');await click('#delegate');
    const first=await host.status();
    check(first.status==='offered');
    const result=await handoff(host,first.offerId,run);
    check((await host.status()).status==='armed');
    await click('#next');
    const done=await host.status();
    check(done.status==='done'&&done.written===3&&done.held===1&&done.offerId===null);
    await inspect(true);
    if(snapshot)await snapshot(await p.screenshot({animations:'disabled'}));
    await click('#next');await inspect(false);
    check((await host.status()).status==='idle');
    return {scope:'synthetic draft integration only',...metadata(result.version),
      calls:result.calls,localBridge:result.events,afterExit:'armed',writes:done.written,
      review:done.held,verifiedCells:8,secondLoadWrites:0};
  }finally{await ui.close()}
}
async function open(){
  await preflight();
  const ui=await openSheet({headless:false});
  const stop=()=>{void ui.close()};
  process.once('SIGINT',stop);process.once('SIGTERM',stop);
  let attempted=null;
  try{
    while(!ui.page.isClosed()){
      const state=await ui.host.status();
      if(state.status==='offered'&&state.offerId!==attempted){
        attempted=state.offerId;
        try{await handoff(ui.host,state.offerId,run);console.log('已启用一次。请在页面中核对剩余时间。')}
        catch(err){if(!ui.page.isClosed())console.error('未启用，请在页面中核对。',reason(err))}
      }
      await sleep(200);
    }
  }catch(e){if(!ui.page.isClosed())throw e}
  finally{process.off('SIGINT',stop);process.off('SIGTERM',stop);await ui.close()}
}
function reason(err){
  return err?.message==='Sheet request refused.'&&/^[A-Z_]{2,24}$/.test(err.code)?err.code:'UNAVAILABLE';
}
async function main(){
  const mode=process.argv[2];
  if(process.argv.length!==3||!['--check','--verify','--open'].includes(mode))throw failure('CHOOSE_MODE');
  if(mode==='--open')return open();
  const status=mode==='--check'?await preflight():await verify();
  console.log(JSON.stringify(status,null,2));
}
if(require.main===module)main().catch(e=>{
  console.error('Sheet Harness 未完成。',reason(e));process.exitCode=1;
});
module.exports={checkConfig,overlay,run,preflight,verify};
