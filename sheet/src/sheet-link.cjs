'use strict';

// The owner keeps openSheet() alive. A disposable MCP process gets only
// the path to this one-off local capability, never a browser handle.
const fs=require('node:fs');
const net=require('node:net');
const {once}=require('node:events');
const {dirname}=require('node:path');
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const endpoint=/^\/tmp\/rl-sheet-[A-Za-z0-9]{6}\/control\.sock$/;
const timeout=3000;
const denied=()=>Error('Sheet operation unavailable.');
function need(condition){if(!condition)throw denied()}

// Construct a fresh four-field value before serialization. In particular,
// never stringify an arbitrary host result or read its accessors.
function receipt(value){
  need(value && typeof value==='object' &&
    [null,Object.prototype].includes(Object.getPrototypeOf(value)) &&
    Reflect.ownKeys(value).length===4);
  const data={};
  for(const k of ['status','offerId','written','held']){
    const d=Object.getOwnPropertyDescriptor(value,k);
    need(d && Object.hasOwn(d,'value'));
    data[k]=d.value;
  }
  const {status,offerId,written,held}=data;
  need([written,held].every(n=>Number.isInteger(n)&&n>=0&&n<=500));
  if(status==='canceled')need(offerId===null);
  else need(['offered','armed','running'].includes(status)&&typeof offerId==='string'&&uuid.test(offerId));
  return data;
}

// One request per socket. EOF delimits the entire request so trailing
// bytes, additional commands and incomplete messages cannot be ignored.
function read(peer){
  // The async iterator can destroy a half-open socket on EOF on Node 23.
  // Explicit listeners leave the write half open for the owner's response.
  return new Promise((resolve,reject)=>{
    const chunks=[];
    let length=0;
    function drop(){
      peer.off('data',data);peer.off('error',fail);
      peer.off('end',end);peer.off('close',fail);
    }
    function fail(){drop();reject(denied())}
    function data(chunk){
      length+=chunk.length;
      if(length>160){fail();peer.destroy();return}
      chunks.push(chunk);
    }
    function end(){
      drop();
      if(!length)return reject(denied());
      resolve(Buffer.concat(chunks).toString('latin1'));
    }
    peer.on('data',data);peer.once('end',end);
    peer.once('error',fail);peer.once('close',fail);
  });
}
async function bounded(fn,peer){
  let timer,abort;
  try{
    const stop=new Promise((_,reject)=>{
      abort=()=>reject(denied());
      timer=setTimeout(abort,timeout);
      peer?.once('close',abort);
    });
    return await Promise.race([stop,fn()]);
  }finally{
    clearTimeout(timer);
    peer?.off('close',abort);
  }
}

async function link(host,offerId){
  let phase='offered',busy=false,closing,dir;
  const events=[],peers=new Set();
  function check(value){
    const data=receipt(value);
    need(data.offerId===offerId && (data.status===phase ||
      (phase==='armed'&&data.status==='running')));
    phase=data.status;
    return data;
  }
  async function serve(peer){
    peer.on('error',()=>peer.destroy());
    if(closing||peers.size>=16)return peer.destroy();
    peers.add(peer);
    const timer=setTimeout(()=>peer.destroy(),timeout);
    peer.once('close',()=>{clearTimeout(timer);peers.delete(peer)});
    try{
      const request=await read(peer);
      const name=['status','arm','cancel'].find(op=>request===(op==='status'?op:op+' '+offerId));
      need(name&&!busy&&!closing&&phase&&!peer.destroyed);
      if(name==='arm')need(phase==='offered');
      busy=true;
      try{
        // The host also checks the same identifier atomically at mutation.
        let data=check(await bounded(()=>host.status(),peer));
        need(!peer.destroyed&&!closing);
        if(name!=='status'){
          data=receipt(await bounded(()=>host[name](offerId),peer));
          need(!peer.destroyed&&!closing);
          if(name==='arm'){
            need(data.status==='armed'&&data.offerId===offerId);
            phase='armed';
          }else{
            need(data.status==='canceled'&&data.offerId===null);
            phase=null;
          }
        }
        events.push(name);
        peer.end(JSON.stringify(data));
      }catch{
        // A changed offer, ambiguous write or invalid reply ends this link.
        phase=null;
        peer.destroy();
      }finally{busy=false}
    }catch{peer.destroy()}
  }

  const server=net.createServer({allowHalfOpen:true},serve);
  function close(){
    return closing??=(async()=>{
      phase=null;
      for(const peer of peers)peer.destroy();
      if(server.listening)await new Promise(resolve=>server.close(resolve));
      // Node removes its own Unix socket as part of server.close().
      if(dir)fs.rmdirSync(dir);
    })();
  }
  try{
    need(typeof offerId==='string'&&uuid.test(offerId));
    check(await bounded(()=>host.status()));
    // macOS TMPDIR can exceed sockaddr_un.sun_path. Use an owner-only,
    // unpredictable short directory, even with a permissive process umask.
    dir=fs.mkdtempSync('/tmp/rl-sheet-');
    fs.chmodSync(dir,0o700);
    const socket=dir+'/control.sock';
    server.listen({path:socket});
    await once(server,'listening');
    server.on('error',()=>{void close().catch(()=>{})});
    fs.chmodSync(socket,0o600);
    return Object.freeze({socket,close,events:()=>events.slice()});
  }catch{
    await close().catch(()=>{});
    throw denied();
  }
}

function remote(socket){
  async function call(name,args){
    let peer,timer;
    try{
      need(typeof socket==='string'&&endpoint.test(socket));
      const dir=fs.lstatSync(dirname(socket)),file=fs.lstatSync(socket);
      need(dir.isDirectory()&&dir.uid===process.getuid()&&(dir.mode&0o777)===0o700);
      need(file.isSocket()&&file.uid===dir.uid&&(file.mode&0o777)===0o600);
      const [id]=args;
      need(name==='status'?args.length===0:args.length===1&&typeof id==='string'&&uuid.test(id));
      peer=net.createConnection({path:socket});
      // A transport error after EOF must not crash a reused relay.
      peer.on('error',()=>peer.destroy());
      timer=setTimeout(()=>peer.destroy(),timeout+250);
      peer.end(name==='status'?name:name+' '+id);
      const raw=await read(peer);
      const data=receipt(JSON.parse(raw));
      // Reject duplicate fields, trailing bytes and unexpected responses.
      need(JSON.stringify(data)===raw);
      if(name==='arm')need(data.status==='armed'&&data.offerId===id);
      if(name==='cancel')need(data.status==='canceled');
      if(name==='status')need(data.status!=='canceled');
      return data;
    }catch{throw denied()}
    finally{clearTimeout(timer);peer?.destroy()}
  }
  return Object.freeze({
    status:(...args)=>call('status',args),
    arm:(...args)=>call('arm',args),
    cancel:(...args)=>call('cancel',args)
  });
}

module.exports={link,remote,receipt};
