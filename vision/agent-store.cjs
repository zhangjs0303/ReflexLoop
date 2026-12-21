'use strict';

// Optional local, bounded, replayable visual memory. A dedicated directory
// and a per-session lease isolate it from the structured workflow vault.
// The archive is evidence, never permission to control a host.
const path=require('node:path');
const {createHash}=require('node:crypto');
const {isProxy}=require('node:util/types');
const {isDeepStrictEqual:same}=require('node:util');
const {createAgentLoop,createRecordedLoop}=require('./agent-loop.cjs');
const {encodePlane}=require('./highlight.cjs');
const {openJournalVault,clearJournalVault}=require('./vault.cjs');
const KIND='reflexloop-agent-replay-v1';
const limit=256,encodedLimit=31*1024*1024,decodedLimit=512*1024*1024;
const hash=value=>createHash('sha256').update(value).digest('hex');
function need(ok,reason='invalid-agent-history'){
  if(!ok)throw Object.assign(Error(reason),{code:reason});
}
const integer=(n,lo,hi=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(n)&&n>=lo&&n<=hi;
const text=(s,n)=>typeof s==='string'&&s.trim()&&s.length<=n&&!/[\uD800-\uDFFF]/u.test(s);
const digest=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const now=()=>{const n=Date.now();need(integer(n,1));return n;};
function directory(dir){
  need(typeof dir==='string'&&path.isAbsolute(dir)&&!dir.includes('\0')&&
    !dir.split('/').some(k=>k==='.'||k==='..')&&path.resolve(dir)!=='/','agent-directory');
  return path.join(dir,'.reflexloop-agent');
}
function plain(value,keys){
  need(value&&typeof value==='object'&&!isProxy(value)&&Object.getPrototypeOf(value)===Object.prototype);
  const d=Object.getOwnPropertyDescriptors(value);
  need(Reflect.ownKeys(d).every(k=>keys.includes(k)&&d[k].enumerable&&Object.hasOwn(d[k],'value')));
  return Object.fromEntries(Object.keys(d).map(k=>[k,d[k].value]));
}
function clearStoredAgent(memoryDir){
  clearJournalVault(directory(memoryDir),v=>v.kind===KIND&&digest(v.binding));
}
const proof=({elapsedMs,callbackMs,...state})=>hash(JSON.stringify(state));
const blank=()=>({frames:[],turns:[]});
function header(v,binding){
  need(v.kind===KIND&&digest(v.binding)&&integer(v.floor,0)&&typeof v.locked==='boolean'&&
    integer(v.born,1)&&integer(v.written,v.born)&&Array.isArray(v.frames)&&
    Array.isArray(v.turns)&&v.turns.length<=limit&&v.frames.length<=2*v.turns.length&&
    (!v.locked||!v.turns.length));
  need(v.binding===binding,'agent-policy-mismatch');
}

// The only inputs to recovery are authenticated records. Replay hits no
// application callbacks, only this closed pair of pure receipt lookups.
// A historic local event may increment the audit clock, never teach itself.
async function restore(loop,scope,archive,floor,controlChecks,trackEffect){
  let last=0,decoded=0;
  const frame=index=>{
    need(integer(index,0,archive.frames.length-1));
    const s=archive.frames[index];
    need(typeof s==='string'&&s.length<=4*Math.ceil(8388608/3));
    const data=Buffer.from(s,'base64');
    need(data.length>=45&&data.length<=8388608&&data.toString('base64')===s);
    decoded+=3*data.readUInt32BE(16)*data.readUInt32BE(20);
    need(decoded<=decodedLimit);
    return data;
  };
  for(const step of archive.turns){
    const {version,route,action,check}=step;
    need(integer(version,last+1,floor)&&['agent','local'].includes(route)&&digest(check));
    const before=frame(step.pre),after=frame(step.post);
    const result=await loop.run({scope,version,before,
      perform(){
        need(route==='agent');
        return {action,after,verified:true};
      },
      tryLocal:route==='local'?({action:chosen})=>{
        need(same(chosen,action));
        return {after,verified:true};
      }:undefined});
    need(result.status==='selected'&&result.route===route&&proof(result)===check,'agent-replay-mismatch');
    if(controlChecks&&route==='agent'&&Object.hasOwn(controlChecks,result.mechanism)&&
       (result.shadowAccepted||result.repeatAccepted))controlChecks[result.mechanism]++;
    if(trackEffect)need(integer(step.through,version+1,floor));
    else need(!Object.hasOwn(step,'through'));
    last=trackEffect?step.through:version;
  }
  need(!last||last===floor);
  return decoded;
}

async function openStoredAgent(raw){return openJournal(raw);}
async function openJournal(raw,readEffectVersion){
  const options=plain(raw,['scope','memoryDir','policyId','retentionMs','retainScreens',
    'factorLimit','shadowMatches','auditEvery','sceneLimit','reorder','auto','visualMatch','visualProfiles','adaptive']);
  const {scope,memoryDir,policyId,retentionMs=86400000,retainScreens,
    factorLimit=12,shadowMatches=2,auditEvery=8,sceneLimit=1,reorder=false,auto=false,visualMatch=false}=options;
  need(retainScreens===true&&text(scope,1024)&&text(policyId,256)&&
    integer(retentionMs,1000,2592000000),'agent-store-options');
  const settings={factorLimit,shadowMatches,auditEvery,sceneLimit};
  if(reorder!==false)settings.reorder=reorder;
  if(auto!==false)settings.auto=auto;
  if(visualMatch!==false)settings.visualMatch=visualMatch;
  if(options.visualProfiles!==undefined)settings.visualProfiles=options.visualProfiles;
  if(options.adaptive!==undefined&&options.adaptive!==false)settings.adaptive=options.adaptive;
  createAgentLoop(settings); // reject invalid options before touching disk
  const trackEffect=typeof readEffectVersion==='function';
  const binding=hash(JSON.stringify([trackEffect?'pixel-host-through-v1':KIND,scope,policyId,retentionMs,settings]));
  let floor=0,locked=false,born=now(),written=born,archive=blank(),busy=false,closed=false;
  const store=openJournalVault(directory(memoryDir));
  let dirty=false,retired=false,replaying=false,decoded=0,encoded=0,loop,capacity=false;
  const indices=new Map();
  // Index only sanitized RGB encodings. No user PNG metadata, callback
  // strings, task descriptions, screenshot filenames or keys enter the log.
  function add(plane){
    decoded+=plane.pixels.length;
    need(decoded<=decodedLimit,'agent-history-full');
    const {png}=encodePlane(plane);
    need(png.length<=8388608,'agent-history-full');
    const key=hash(png);
    if(indices.has(key))return indices.get(key);
    const value=png.toString('base64');
    encoded+=value.length;
    need(encoded<=encodedLimit,'agent-history-full');
    const id=archive.frames.push(value)-1;
    indices.set(key,id);
    return id;
  }
  function record({version,frame,after,action,result}){
    if(replaying)return;
    try{
      const pre=add(frame),post=add(after);
      archive.turns.push({version,route:result.route,action,pre,post,check:proof(result)});
    }catch{
      // The physical click may have succeeded. Preserve its selected status,
      // but never resume from a truncated prefix or offer a second action.
      capacity=true;
    }
  }
  function make(){
    return createRecordedLoop(settings,{scope,floor:archive.turns.length?0:floor,locked,record});
  }
  function lock(){
    locked=true;
    archive=blank();indices.clear();encoded=decoded=0;
    loop=make();
  }
  function expired(at){return at<written||at<born||at-born>=retentionMs;}
  function retire(at){
    archive=blank();indices.clear();encoded=decoded=0;
    born=written=at;retired=true;loop=make();
  }
  function snapshot(blocked,at){
    return {kind:KIND,binding,floor,locked:blocked,born:blocked?at:born,written:at,
      ...(blocked?blank():archive)};
  }
  try{
    const prior=store.read();
    if(prior!==null){
      header(prior,binding);
      ({floor,locked,born,written}=prior);
      if(expired(now()))retire(now());
      else{
        archive={turns:prior.turns,frames:prior.frames};
        for(const [i,f] of archive.frames.entries()){
          need(typeof f==='string'&&(encoded+=f.length)<=encodedLimit);
          indices.set(hash(Buffer.from(f,'base64')),i);
        }
      }
    }
    loop=make();
    replaying=true;
    const controlChecks=settings.adaptive?{fixed:0,motion:0,order:0}:undefined;
    decoded=await restore(loop,scope,archive,floor,controlChecks,trackEffect);
    replaying=false;
    if(expired(now()))retire(now());
    const {readyHabits,checks,examples,profiles}=loop.stats();
    const resume=Object.freeze({restored:archive.turns.length>0,versionFloor:floor,
      ...(controlChecks?{controlChecks:Object.freeze(locked||retired?
        {fixed:0,motion:0,order:0}:controlChecks)}:{}),
      locked,turns:archive.turns.length,...(visualMatch||settings.adaptive?
        {visualState:Object.freeze(profiles?
          {profiles:Object.freeze(profiles.map(p=>Object.freeze(p)))}:{readyHabits,checks,examples})}:{})});
    function idle(){
      need(!closed,'agent-store-closed');
      need(!busy,'already-running');
    }
    async function run(input){
      idle();busy=true;
      try{
        const req=plain(input,['scope','version','before','perform','tryLocal']);
        need(req.scope===scope,'agent-scope-mismatch');
        need(integer(req.version,1)&&typeof req.perform==='function'&&
          (req.tryLocal===undefined||typeof req.tryLocal==='function'),'invalid-agent-turn');
        const at=now();
        if(expired(at))retire(at);
        if(trackEffect)need(req.version>floor,'stale-version');
        if(locked||req.version<=floor)return await loop.run(req);
        need(!capacity&&archive.turns.length<limit,'agent-history-full');
        if(!dirty){
          // Preserve a stop before exposing a live callback. No new session
          // can act on the old evidence if this batch exits without commit.
          store.save(snapshot(true,at));
          dirty=true;
        }
        floor=req.version;
        locked=true;
        try{
          const result=await loop.run(req);
          // In the high-level driver, both the pre-click frame and the
          // independently re-captured post-click frame have been consumed.
          if(trackEffect&&result.status==='selected'&&!capacity){
            const through=readEffectVersion();
            need(integer(through,req.version+1),'stale-effect');
            archive.turns.at(-1).through=floor=through;
          }
          written=now();
          if(result.status!=='selected'||capacity){
            lock(); result.locked=true;
          }else locked=false;
          return result;
        }catch(error){
          lock();throw error;
        }
      }finally{busy=false;}
    }
    function end(abort){
      if(closed)return;
      idle();closed=true;
      try{
        const at=now();
        if(expired(at))retire(at);
        if(abort||dirty||retired)store.save(snapshot(abort||locked,at));
        if(!abort&&capacity)need(false,'agent-history-full');
      }finally{
        loop=null;archive=blank();indices.clear();store.close();
      }
    }
    return Object.freeze({run,resume,close:()=>end(false),abort:()=>end(true)});
  }catch(error){store.close();throw error;}
}
module.exports={openStoredAgent,clearStoredAgent};
Object.defineProperty(module.exports,'openPreviewJournal',{value:(memory,settings,readEffectVersion)=>{
  const config=plain(memory,['memoryDir','scope','policyId','retentionMs','retainScreens']);
  need(text(config.scope,1024)&&typeof readEffectVersion==='function','agent-store-options');
  return openJournal({...config,...settings,scope:settings.scope(config.scope)},readEffectVersion);
}});
