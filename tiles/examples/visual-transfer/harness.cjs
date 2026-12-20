'use strict';
// A real, one-task DSH process for each requested decision. Only playfield
// pixels and a game request in a new empty working directory. No API fallback.
const {spawn,execFileSync}=require('node:child_process');
const {performance}=require('node:perf_hooks');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createHash}=require('node:crypto');
const readline=require('node:readline');
const binary='/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh';
const patch=path.resolve(__dirname,'screen-only.yml');
const args=['--profile','headless','--patch',patch];
const hash=b=>createHash('sha256').update(b).digest('hex');
const cmdEnv=()=>Object.fromEntries(['HOME','PATH','TMPDIR','LANG','USER','LOGNAME','LC_CTYPE','SHELL'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
function check() {
  const options={env:cmdEnv(),cwd:os.tmpdir(),encoding:'utf8',stdio:['ignore','pipe','ignore']};
  const version=execFileSync(binary,['--version'],options).trim();
  if(!/^[0-9.]+[-.a-z0-9]*$/i.test(version))throw Error('Harness version unknown');
  const config=execFileSync(binary,[...args,'--dump-config'],options);
  const sections=config.split(/^[-] id: /m);
  const get=id=>sections.find(x=>x.startsWith(id+'\n'))||'';
  if(!/model: deepseek-flash\b/.test(get('agent-default-model'))||!/provider: deepseek-account/.test(get('agent-default-model')))throw Error('Unknown provider');
  for(const id of ['tool-bash','tool-web','tool-workflow','tool-skill','agent-instructions','working-directory-context','tool-fs-search']){
    if(!get(id).includes('disabled: true'))throw Error('DSH tool isolation not confirmed for '+id);
  }
  if(!get('tool-fs').includes('readImage: true'))throw Error('No image capability');
  return {version,provider:'deepseek-account',model:'deepseek-flash',profile:'headless',patch:hash(fs.readFileSync(patch))};
}

function message(examples) {
  return [
    'Use read_image on board.png, the complete current game screen. Solve ONE match-three move visually. Do not use other tools or write code.',
    'Swap two edge-adjacent cells, horizontally or vertically. The swap must create a straight horizontal or vertical line of at least three identical tokens. One line is enough. No diagonals.',
    'Rows are letters from top to bottom. Columns are numbers from left to right. Identical small token letters mean the same piece. Check the two cells and resulting line against this screenshot.',
    ...(examples.length?['These previously successful practice patterns are shown as relative offsets (row delta, column delta), never absolute positions. In each, swap the donor with the origin; donor and the other two offsets share a token, the origin differs. Rotations and reflections also work.',JSON.stringify(examples.map(({d,p,q})=>({donor:d,others:[p,q]})))] : []),
    'Return only a JSON object with two keys "from" and "to". Each value must be a single cell address written as a letter then a digit. No extra text.'
  ].join('\n');
}
function parse(reply){
  const m=reply.trim().replace(/^\x60\x60\x60(?:json)?\s*/i,'').replace(/\s*\x60\x60\x60$/,'');
  try {
    const v=JSON.parse(m);
    if(Object.keys(v).length!==2||[v.from,v.to].some(x=>typeof x!=='string'||!/^[A-Z][1-9]$/i.test(x)))return null;
    return [v.from,v.to].flatMap(s=>[s.toUpperCase().charCodeAt(0)-64,+s[1]]);
  }catch{return null}
}
const classify=text=>{
  for(const [tag,p] of [
    ['AUTH',/unauthori[zs]ed|insufficient.balance|\b401\b|\b403\b|\b402\b|not authenticated|authentication|credentials?|api.?key|not logged|log[ -]?in|sign[ -]?in|no auth|未登录|请先登录/i],
    ['CONFIG',/missing.service|failed to load|invalid config|plugin|dependency|injection|cannot resolve/i],
    ['NETWORK',/network|timeout|ECONN|ETIMEDOUT|fetch failed|connect.*fail|socket|dns|ENOTFOUND/i],
    ['QUOTA',/quota|429|rate limit/i],
    ['PERMISSION',/approval|permission|eperm|eacces/i]
  ])if(p.test(text))return tag;
  return 'OTHER';
};
async function decide(png,examples,limit=60000){
  const tick=performance.now(),dir=fs.mkdtempSync(path.join(os.tmpdir(),'tiles-'));
  const h={imageRead:false,steps:0,started:false,tools:[],stepTimes:[],answer:false,exit:null};
  const ms=()=>performance.now()-tick;
  const task=message(examples);
  h.promptSha=hash(task);h.imageSha=hash(png);
  let reply='',error='',invalid=false,timeout=false;
  const ids=new Set();
  try{
    fs.writeFileSync(path.join(dir,'board.png'),png,{flag:'wx'});
    const child=spawn(binary,[...args,'--permission-mode','read-only','--approval-policy','never','--json','-'],
       {cwd:dir,env:cmdEnv(),stdio:['pipe','pipe','pipe'],windowsHide:true});
    child.stdin.on('error',()=>{}); child.stdin.end(task);
    const kill=setTimeout(()=>{timeout=true;child.kill('SIGKILL');},Math.max(1,limit-ms()));
    // Do not persist the JSON event stream, full diagnostics or private model thoughts.
    child.stderr.on('data',b=>{error=(error+b.toString()).slice(-4096)});
    const lines=readline.createInterface({input:child.stdout,crlfDelay:Infinity});
    lines.on('line',line=>{
      let e;
      try{e=JSON.parse(line)}catch{return}
      switch(e.type){
        case 'session': h.started=true;h.startupMs=ms();break;
        case 'status':
          if(e.phase==='step_start'&&h.firstStepMs===undefined)h.firstStepMs=ms();
          if(e.phase==='step_end'){h.steps++;h.stepTimes.push(ms())}
          break;
        case 'tool_call': {
          const a=e.input||{};
          const file=Object.values(a).find(x=>typeof x==='string'&&path.resolve(dir,x)===path.join(dir,'board.png'));
          if(e.tool==='read_image'&&file){ids.add(e.callId);h.tools.push('read_image');}
          else {h.tools.push('unexpected');invalid=true;child.kill('SIGKILL');}
          break;
        }
        case 'tool_result':
          if(ids.has(e.callId)&&e.status==='completed'){h.imageRead=true;h.imageAtMs=ms()}
          else if(ids.has(e.callId))h.imageError=true;
          break;
        case 'final':
          h.finalMs=ms();
          reply=typeof e.text==='string'?e.text:'';
          h.answer=!!reply;
          break;
      }
    });
    try {
      h.exit=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',code=>resolve(code))});
    }finally{clearTimeout(kill);lines.close()}
    const action=!timeout&&!invalid&&h.exit===0&&h.imageRead?parse(reply):null;
    h.reason=timeout?'TIMEOUT':invalid?'UNEXPECTED_TOOL':h.exit!==0?classify(error):!h.imageRead?'NO_IMAGE':!action?'INVALID_ANSWER':'OK';
    if(h.exit!==0){
      h.errorCodes=Array.from(new Set(error.match(/\b[A-Z][A-Z_]{4,42}\b/g)||[])).filter(x=>/^(AUTH|ACCOUNT|API|MISSING|NO_|ERR|MODEL|AGENT|SESSION|CONNECTION|DEEPSEEK|INVALID|PROVIDER|NOT_|UNAUTHORIZED|CREDENTIAL|LLM)/.test(x)).slice(-6);
    }
    h.ms=ms();
    return {action,harness:h};
  }finally{
    fs.rmSync(dir,{recursive:true,force:true});
  }
}
module.exports={check,decide,parse,message,hash};
