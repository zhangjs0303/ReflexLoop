'use strict';

// Only the three relative offsets used by vision.find() can cross sessions.
// No implicit disk access. A file represents one task, not an action permit.
const fs=require('node:fs/promises');
const {constants}=require('node:fs');
const path=require('node:path');
const scope='reflexloop.match3',version=1,limit=4096;
const invalid='TILE_FORMAT',changed='TILE_CHANGED',unsafe='TILE_UNSAFE',busy='TILE_BUSY';
function check(ok,code=invalid){
  if(!ok)throw Object.assign(new Error('Tile memory unavailable.'),{code});
}
function own(obj,key){
  const d=Object.getOwnPropertyDescriptor(obj,key);
  check(d&&Object.hasOwn(d,'value'));
  return d.value;
}
function array(value,max){
  check(Array.isArray(value));
  const count=own(value,'length');
  check(count<=max&&Reflect.ownKeys(value).length===count+1);
  return Array.from({length:count},(_,i)=>own(value,i));
}
function vector(obj,key){
  const v=array(own(obj,key),2);
  check(v.length===2&&v.every(x=>Number.isInteger(x)&&Math.abs(x)<=2));
  return [v[0]||0,v[1]||0];
}
const equal=(a,b)=>a[0]===b[0]&&a[1]===b[1];
function clean(obj,fromDisk){
  check(obj&&typeof obj==='object'&&[null,Object.prototype].includes(Object.getPrototypeOf(obj)));
  const withSeed=!fromDisk&&Object.hasOwn(obj,'seed');
  check(Reflect.ownKeys(obj).length===(withSeed?4:3));
  if(withSeed){
    const seed=own(obj,'seed');
    check(seed===undefined||Number.isSafeInteger(seed));
  }
  const d=vector(obj,'d'),p=vector(obj,'p'),q=vector(obj,'q');
  check(Math.abs(d[0])+Math.abs(d[1])===1&&!equal(d,p)&&!equal(d,q));
  check(!equal(p,q)&&!equal(p,[0,0])&&!equal(q,[0,0]));
  check([0,1].some(i=>p[1-i]===0&&q[1-i]===0&&
    Math.max(0,p[i],q[i])-Math.min(0,p[i],q[i])===2));
  return {d,p,q};
}

// A line through the origin has the origin in the middle or at one end.
// In the middle the adjacent donor can only be perpendicular. At an end
// either perpendicular or inline is possible. Preserve first orientation.
function shape({d,p,q}){
  const dot=(a,b)=>a[0]*b[0]+a[1]*b[1];
  return dot(p,q)<0?'middle':dot(d,p)===0?'end-perpendicular':'end-inline';
}
function merge(current,input,fromDisk){
  const values=new Map(current.map(o=>[shape(o),o]));
  for(const item of array(input,fromDisk?3:256)){
    const pattern=clean(item,fromDisk),key=shape(pattern);
    if(!values.has(key))values.set(key,pattern);
    else check(!fromDisk);
  }
  return Array.from(values.values());
}
function parseMemory(text){
  check(typeof text==='string'&&text.length<=limit&&Buffer.byteLength(text)<=limit);
  let doc;
  try{doc=JSON.parse(text)}catch{check(false)}
  check(doc&&typeof doc==='object'&&Object.keys(doc).length===3&&
    own(doc,'version')===version&&own(doc,'scope')===scope);
  const result=merge([],own(doc,'patterns'),true);
  // The format contains only fixed ASCII names and small integers. Refuse
  // duplicate JSON fields, non-canonical numbers and escaped lookalike keys.
  check(text.replace(/[ \r\t\n]/g,'')===JSON.stringify(doc));
  return result;
}

async function location(file){
  check(typeof file==='string'&&path.isAbsolute(file)&&file===path.resolve(file)&&
    path.basename(file)&&!/[\x00-\x1f]/.test(file)&&typeof process.getuid==='function',unsafe);
  // Standard macOS aliases are root-owned links to directories in /private.
  if(process.platform==='darwin'&&/^\/(var|tmp)\//.test(file))file='/private'+file;
  const dir=path.dirname(file);
  check(await fs.realpath(dir)===dir,unsafe);
  const st=await fs.lstat(dir);
  check(st.isDirectory()&&st.uid===process.getuid()&&!(st.mode&0o022),unsafe);
  return file;
}
function metadata(st){
  check(st.isFile()&&st.uid===BigInt(process.getuid())&&st.nlink===1n&&
    (st.mode&0o7777n)===0o600n&&st.size<=BigInt(limit),unsafe);
  return [st.dev,st.ino,st.ctimeNs,st.mtimeNs,st.size].join('/');
}
const attr={bigint:true};
async function read(file){
  let stat;
  try{stat=await fs.lstat(file,attr)}catch(e){if(e.code==='ENOENT')return null;throw e}
  const stamp=metadata(stat);
  const fd=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    check(metadata(await fd.stat(attr))===stamp,changed);
    const buf=Buffer.alloc(limit+1);
    const {bytesRead}=await fd.read(buf,0,buf.length,0);
    check(bytesRead===Number(stat.size)&&metadata(await fd.stat(attr))===stamp,changed);
    const text=buf.toString('utf8',0,bytesRead);
    const patterns=parseMemory(text);
    check(metadata(await fs.lstat(file,attr))===stamp,changed);
    return {file,stamp,text,patterns};
  }finally{await fd.close()}
}

// A short-lived directory serializes cooperating writers and keeps staging
// on the destination filesystem. Existing or abandoned locks fail closed.
// This uses a local owner-controlled directory, not an adversarial writer.
async function write(file,previous,text){
  const lock=file+'.writing',tmp=path.join(lock,'pending');
  try{await fs.mkdir(lock,{mode:0o700})}catch(e){if(e.code==='EEXIST')check(false,busy);throw e}
  let staged=false;
  try{
    if(text!==null){
      const fd=await fs.open(tmp,'wx',0o600);
      staged=true;
      try{await fd.writeFile(text,'utf8');await fd.sync();metadata(await fd.stat(attr))}
      finally{await fd.close()}
    }
    const actual=await read(file);
    if(!actual&&text===null)return false;
    if(actual&&!previous)check(false,'TILE_LOAD_FIRST');
    check((!actual&&!previous)||(actual&&previous&&actual.stamp===previous.stamp&&actual.text===previous.text),changed);
    if(text===null){await fs.unlink(file);return true}
    if(actual)await fs.rename(tmp,file);
    else{
      // Refuse a competing create even after the absence check.
      await fs.link(tmp,file);
      await fs.unlink(tmp);
    }
    staged=false;
    const saved=await read(file);
    check(saved&&saved.text===text,changed);
    return saved;
  }finally{
    if(staged)await fs.unlink(tmp);
    await fs.rmdir(lock);
  }
}
function createMemory(){
  let patterns=[],previous=null,running=false;
  async function exclusive(fn){
    check(!running,busy);running=true;
    try{return await fn()}finally{running=false}
  }
  return Object.freeze({
    patterns:()=>structuredClone(patterns),
    learn(items){
      check(!running,busy);
      const before=patterns.length;
      patterns=merge(patterns,items,false);
      return patterns.length-before;
    },
    clear(){
      check(!running,busy);
      const count=patterns.length;patterns=[];return count;
    },
    save:file=>exclusive(async()=>{
      file=await location(file);
      const text=JSON.stringify({version,scope,patterns})+'\n';
      previous=await write(file,previous?.file===file?previous:null,text);
      return patterns.length;
    }),
    restore:file=>exclusive(async()=>{
      const saved=await read(await location(file));
      check(saved,'ENOENT');
      previous=saved;patterns=saved.patterns;
      return patterns.length;
    }),
    remove:file=>exclusive(async()=>{
      file=await location(file);
      const known=previous?.file===file?previous:null;
      const removed=await write(file,known,null);
      if(known&&removed)previous=null;
      return removed;
    })
  });
}
module.exports={createMemory,parseMemory,shape};
