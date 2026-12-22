'use strict';

// Local POSIX store for an already minimized, host-generated JSON object.
// A private sidecar protects a detached record, not a compromised account
// or a rollback of the whole directory. Use a trusted local filesystem.
const fs=require('node:fs');
const path=require('node:path');
const {randomBytes,createCipheriv,createDecipheriv}=require('node:crypto');
const {isDeepStrictEqual:same}=require('node:util');
const C=fs.constants;
const limit=4*1024*1024,nonceBytes=12,tagBytes=16;
const format=Buffer.from('RLVAULT1'),keyFormat=Buffer.from('RLKEY001');
const head=format.length+nonceBytes,overhead=head+tagBytes;
const names={key:'reflexloop.key',record:'reflexloop.sealed',lock:'reflexloop.lock',tmp:'reflexloop.pending'};
const id=(a,b)=>a&&b&&a.ino===b.ino&&a.dev===b.dev;
class VaultError extends Error {
  constructor(code){super(code);this.code=code;}
}
function need(test,code='vault-unsafe'){if(!test)throw new VaultError(code);}
function safe(op){
  try{return op();}
  catch(e){throw e instanceof VaultError?e:new VaultError('vault-io');}
}
const stat=p=>fs.lstatSync(p,{bigint:true,throwIfNoEntry:false});
const checkOwner=(s,mode)=>s.uid===BigInt(process.geteuid())&&(s.mode&0o7777n)===mode;
function directory(dir,create){
  need(['linux','darwin'].includes(process.platform),'vault-platform');
  need(typeof dir==='string'&&path.isAbsolute(dir)&&!dir.includes('\0')&&
    !dir.split('/').some(p=>p==='.'||p==='..'),'vault-directory');
  let root=path.resolve(dir);
  need(root!=='/','vault-directory');
  // macOS has root-owned /tmp and /var aliases, including os.tmpdir().
  const base=root.split('/')[1];
  if(process.platform==='darwin'&&['tmp','var'].includes(base)){
    const s=stat('/'+base);
    if(s?.isSymbolicLink()){
      need(s.uid===0n&&path.resolve('/',fs.readlinkSync('/'+base))==='/private/'+base);
      root='/private'+root;
    }
  }
  let ancestor='/';
  for(const part of root.slice(1).split('/').slice(0,-1)){
    ancestor=path.join(ancestor,part);
    const s=stat(ancestor);
    need(s?.isDirectory()&&(s.uid===0n||s.uid===BigInt(process.geteuid()))&&
      (!(s.mode&0o022n)||(s.mode&0o1000n)),'vault-directory');
  }
  if(!stat(root)){
    if(!create)return null;
    try{fs.mkdirSync(root,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
  }
  const check=()=>{
    const s=stat(root);
    need(s?.isDirectory()&&checkOwner(s,0o700n),'vault-directory');
    return s;
  };
  const current=check();
  const fd=fs.openSync(root,C.O_RDONLY|C.O_DIRECTORY|C.O_NOFOLLOW);
  try{need(id(current,fs.fstatSync(fd,{bigint:true})),'vault-directory');}
  catch(e){fs.closeSync(fd);throw e;}
  return {fd,file(key){
    need(id(check(),current),'vault-directory');
    return path.join(root,names[key]);
  }};
}
function privateFile(s){
  need(s?.isFile()&&s.nlink===1n&&checkOwner(s,0o600n),'vault-file');
  return s;
}
function createFile(name,data,busy=false){
  let fd,initial;
  try{fd=fs.openSync(name,C.O_WRONLY|C.O_CREAT|C.O_EXCL|C.O_NOFOLLOW,0o600);}
  catch(e){
    if(e.code==='EEXIST')throw new VaultError(busy?'vault-busy':'vault-conflict');
    throw e;
  }
  try{
    initial=privateFile(fs.fstatSync(fd,{bigint:true}));
    fs.writeFileSync(fd,data);
    fs.fsyncSync(fd);
    need(id(initial,privateFile(stat(name))),'vault-conflict');
    return initial;
  }catch(error){
    // Failed writes must not strand a partial key, lock or staged record.
    // Keep the descriptor open through the identity check.
    if(initial&&id(initial,stat(name)))fs.unlinkSync(name);
    throw error;
  }finally{fs.closeSync(fd);}
}
function readFile(file,expected,max){
  const fd=fs.openSync(file,C.O_RDONLY|C.O_NONBLOCK|C.O_NOFOLLOW);
  try{
    const s=privateFile(fs.fstatSync(fd,{bigint:true}));
    need(id(s,expected),'vault-conflict');
    need(s.size<=BigInt(max),'vault-size');
    const bytes=Buffer.alloc(Number(s.size));
    for(let at=0;at<bytes.length;){
      const n=fs.readSync(fd,bytes,at,bytes.length-at,null);
      need(n>0,'vault-invalid');at+=n;
    }
    need(fs.fstatSync(fd,{bigint:true}).size===s.size,'vault-conflict');
    return bytes;
  }finally{fs.closeSync(fd);}
}
function seal(value,key,capacity){
  let bytes;
  try{
    need(value&&typeof value==='object','vault-value');
    bytes=Buffer.from(JSON.stringify(value));
    need(bytes.length<=capacity,'vault-size');
    need(same(value,JSON.parse(bytes.toString('utf8'))),'vault-value');
    const nonce=randomBytes(nonceBytes);
    const cipher=createCipheriv('aes-256-gcm',key,nonce,{authTagLength:tagBytes});
    cipher.setAAD(format);
    return Buffer.concat([format,nonce,cipher.update(bytes),cipher.final(),cipher.getAuthTag()]);
  }catch(e){throw e instanceof VaultError?e:new VaultError('vault-value');}
  finally{bytes?.fill(0);}
}
function unseal(bytes,key){
  let data;
  try{
    need(bytes.length>overhead&&bytes.subarray(0,format.length).equals(format));
    const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(format.length,head),
      {authTagLength:tagBytes});
    decipher.setAAD(format);decipher.setAuthTag(bytes.subarray(-tagBytes));
    data=decipher.update(bytes.subarray(head,-tagBytes));
    decipher.final();
    const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data));
    need(value&&typeof value==='object');
    return value;
  }catch{throw new VaultError('vault-invalid');}
  finally{data?.fill(0);}
}

function acquire(dir,clear,journal=false){
  const capacity=journal?32*1024*1024:limit;
  const opened=directory(dir,!clear);
  if(!opened)return;
  const {fd,file}=opened;
  const sync=()=>fs.fsyncSync(fd);
  let lock,closed=false,record,keyFile,raw,consumed=false,staged;
  function check(){
    need(!closed,'vault-closed');
    need(id(lock,privateFile(stat(file('lock')))),'vault-lock');
  }
  function remove(name,expected){
    const p=file(name);
    need(id(expected,privateFile(stat(p))),'vault-conflict');
    fs.unlinkSync(p);sync();
  }
  function close(){
    if(closed)return;
    closed=true;raw?.fill(0);
    try{
      // Until publish(), the active record is unchanged. EOF cancels a
      // staged journal without disturbing the last durable review marker.
      if(staged)remove('tmp',staged);
    }finally{
      try{if(lock)remove('lock',lock);}
      finally{fs.closeSync(fd);}
    }
  }
  const key=()=>raw.subarray(keyFormat.length);
  function read(){
    check();
    need(!consumed,'vault-consumed');
    if(!record){consumed=true;return null;}
    const value=unseal(readFile(file('record'),record,capacity+overhead),key());
    // A visual journal validates its domain before checkout. It replaces
    // the record with an unresolved marker before the first real callback.
    // A configuration mismatch must leave the original record intact.
    if(journal&&!clear){consumed=true;return value;}
    if(typeof clear==='function')need(clear(value),'vault-invalid');
    // Commit the removal before returning the old rules. Closing without
    // a successful save must never offer this state on the next startup.
    remove('record',record);record=undefined;consumed=true;
    return value;
  }
  function prepare(value){
    check();
    need(!staged,'vault-pending');
    need(!record||consumed,'vault-unread');
    if(!raw){
      raw=Buffer.alloc(keyFormat.length+32);keyFormat.copy(raw);
      const random=randomBytes(32);random.copy(raw,keyFormat.length);random.fill(0);
    }
    const bytes=seal(value,key(),capacity);
    if(!keyFile){keyFile=createFile(file('key'),raw);sync();}
    need(id(keyFile,privateFile(stat(file('key')))),'vault-conflict');
    const temp=file('tmp'),out=file('record');
    const pending=createFile(temp,bytes);
    staged=pending;
    return ()=>{
      check();
      need(staged===pending,'vault-consumed');
      try{
        const now=stat(out);
        need(record?id(record,privateFile(now)):!now,'vault-conflict');
        need(id(keyFile,privateFile(stat(file('key')))),'vault-conflict');
        need(id(pending,privateFile(stat(temp))),'vault-conflict');
        fs.renameSync(temp,out);
        record=pending;consumed=true;sync();
      }catch(e){
        if(id(pending,stat(temp)))remove('tmp',pending);
        throw e;
      }finally{staged=undefined;}
    };
  }
  try{
    lock=createFile(file('lock'),Buffer.from('RLLOCK1 '+process.pid+'\n'),true);
    sync();
    need(!stat(file('tmp')),'vault-conflict');
    keyFile=stat(file('key'));record=stat(file('record'));
    if(record){privateFile(record);need(keyFile,'vault-invalid');}
    if(keyFile){
      raw=readFile(file('key'),privateFile(keyFile),keyFormat.length+32);
      need(raw.length===keyFormat.length+32&&raw.subarray(0,keyFormat.length).equals(keyFormat),'vault-invalid');
    }
    if(clear){
      read();
      if(keyFile)remove('key',keyFile);
      close();return;
    }
    return Object.freeze({read:()=>safe(read),save:value=>safe(()=>prepare(value)()),close:()=>safe(close),
      ...(journal?{prepare:value=>safe(()=>{
        const publish=prepare(value);
        return ()=>safe(publish);
      })}:{})});
  }catch(e){close();throw e;}
}
const openVault=dir=>safe(()=>acquire(dir,false));
const clearVault=dir=>safe(()=>acquire(dir,true));
const openJournalVault=dir=>safe(()=>acquire(dir,false,true));
const clearJournalVault=(dir,owns)=>safe(()=>{
  need(typeof owns==='function','vault-invalid');
  return acquire(dir,owns,true);
});
module.exports={openVault,clearVault,openJournalVault,clearJournalVault};
