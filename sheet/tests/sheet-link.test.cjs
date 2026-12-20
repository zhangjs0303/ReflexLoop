'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const fs=require('node:fs');
const net=require('node:net');
const {dirname,isAbsolute}=require('node:path');
const {Client}=require('@modelcontextprotocol/sdk/client/index.js');
const {McpServer}=require('@modelcontextprotocol/sdk/server/mcp.js');
const {InMemoryTransport}=require('@modelcontextprotocol/sdk/inMemory.js');
const {registerSheetTools}=require('../src/sheet-tools.cjs');
const {link,remote}=require('../src/sheet-link.cjs');
const id='43d70000-0022-4d4c-bb4d-000000000001';
const other='43d70000-0022-4d4c-bb4d-000000000002';
const state=(status='offered',offerId=id)=>({status,offerId,written:0,held:0});
const reject=p=>assert.rejects(p,{message:'Sheet operation unavailable.'});
async function setup(t){
  const h={
    live:state(),mutations:[],checks:0,
    status(){this.checks++;return this.live},
    arm(ref){this.mutations.push(['arm',ref]);return this.live=state('armed')},
    cancel(ref){this.mutations.push(['cancel',ref]);return this.live=state('canceled',null)}
  };
  const bridge=await link(h,id);
  t.after(bridge.close);
  return {h,bridge,client:remote(bridge.socket)};
}
async function raw(path,bytes){
  const s=net.createConnection({path});
  const chunks=[];
  s.on('data',data=>chunks.push(data));
  s.on('error',()=>{});
  const closed=new Promise(resolve=>s.once('close',resolve));
  s.end(bytes);
  await closed;
  return Buffer.concat(chunks).toString();
}
async function mcp(socket,fn){
  const owner=new McpServer({name:'test-sheet',version:'1'});
  const client=new Client({name:'test-client',version:'1'});
  const [a,b]=InMemoryTransport.createLinkedPair();
  registerSheetTools(owner,remote(socket));
  try{
    await Promise.all([owner.connect(a),client.connect(b)]);
    return await fn((op,args={})=>client.callTool({name:'reflexloop_sheet_'+op,arguments:args}));
  }finally{await Promise.allSettled([client.close(),owner.close()])}
}

test('MCP restart preserves the owner, duplicate arm fails, cancel consumes the capability',async t=>{
  const {h,bridge,client}=await setup(t);
  const {socket}=bridge;
  assert(isAbsolute(socket)&&Buffer.byteLength(socket)<104);
  assert.equal(fs.statSync(dirname(socket)).mode&0o777,0o700);
  assert.equal(fs.statSync(socket).mode&0o777,0o600);
  assert.equal(fs.statSync(socket).isSocket(),true);
  assert.deepEqual((await mcp(socket,call=>call('status'))).structuredContent,state());
  assert.deepEqual((await mcp(socket,call=>call('arm',{offerId:id}))).structuredContent,state('armed'));
  await reject(client.arm(id));
  assert.deepEqual(await remote(socket).status(),state('armed'));
  assert.deepEqual(await client.cancel(id),state('canceled',null));
  h.live=state();
  await reject(client.status());
  await reject(client.arm(id));
  assert.deepEqual(h.mutations,[['arm',id],['cancel',id]]);
  bridge.events().push('fake');
  assert.deepEqual(bridge.events(),['status','status','arm','status','cancel']);
  await Promise.all([bridge.close(),bridge.close()]);
  assert.equal(fs.existsSync(dirname(socket)),false);
  await reject(client.status());
});

test('link startup requires a valid owner offer; only local, explicit socket paths accepted',async()=>{
  for(const x of [state('armed'),state('idle',null),state('offered',other),{...state(),other:1}])
    await reject(link({status:()=>x},id));
  for(const x of [null,id.replace('4d4c','1d4c'),[id],{}])
    await reject(link({status:()=>state('offered',x)},x));
  await reject(link({status(){throw Error('private')}},id));
  for(const path of [undefined,1010,'127.0.0.1:1010','relative.sock','/tmp/not-ours.sock'])
    await reject(remote(path).status());
});

test('malformed messages including stale IDs never reach host; a disconnected probe does not consume it',async t=>{
  const {bridge,client,h}=await setup(t);
  for(const input of ['', 'status\n', 'status\0', 'status status', 'arm', 'arm '+other, 'cancel '+other,
    'arm '+id+'\nstatus', 'arm '+id+'\0', 'paste', 'x'.repeat(4000),Buffer.from([255,0,2])])
    assert.equal(await raw(bridge.socket,input),'');
  for(const request of [client.status(id),client.arm(id,other),client.arm([id]),client.cancel(other),client.arm(other)])
    await reject(request);
  assert.deepEqual(bridge.events(),[]);
  assert.equal(h.checks,1);
  assert.deepEqual(h.mutations,[]);
  assert.deepEqual(await client.arm(id),state('armed'));
});

test('changed, expired or malformed host states are never serialized, even before a mutation',async t=>{
  let hooks=0;
  for(const x of [state('offered',other),state('expired',null),state('done',null),state('armed'),
    {...state(),held:501},{...state(),written:-1},{...state(),written:0.1},
    {...state(),private:'cell'},{...state(),[Symbol()]:42},
    {...state(),get written(){hooks++;return 0}},{...state(),toJSON(){hooks++;return 'cell'}}]){
    const {h,bridge,client}=await setup(t);
    h.live=x;
    assert.equal(await raw(bridge.socket,'arm '+id),'');
    h.live=state();
    await reject(client.status());
    assert.deepEqual(bridge.events(),[]);
    assert.deepEqual(h.mutations,[]);
  }
  assert.equal(hooks,0);
});

test('a bad mutation acknowledgement cannot leak, trigger a retry or authorize another sheet',async t=>{
  for(const output of [()=>state('armed',other),()=>state(),()=>({...state('armed'),cell:'private'}),
     ()=>{throw Error('private')},()=>Promise.reject(Error('private'))]){
    const {h,bridge,client}=await setup(t);
    let attempts=0;
    h.arm=()=>{attempts++;return output()};
    assert.equal(await raw(bridge.socket,'arm '+id),'');
    await reject(client.arm(id));
    assert.equal(attempts,1);
    assert.deepEqual(bridge.events(),[]);
  }
  const {h,client}=await setup(t);
  await client.arm(id);
  h.live=state('armed',other);
  await reject(client.cancel(id));
  assert.deepEqual(h.mutations,[['arm',id]]);
});

test('concurrent arm is single use; owner is free to complete once transport closes',async t=>{
  const {h,bridge,client}=await setup(t);
  const results=await Promise.allSettled([client.arm(id),remote(bridge.socket).arm(id)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.deepEqual(h.mutations,[['arm',id]]);
  await bridge.close();
  assert.deepEqual(h.status(),state('armed'));
});

test('close breaks partial requests and prevents a late preflight from calling arm',async t=>{
  const {h,bridge,client}=await setup(t);
  const idle=net.createConnection({path:bridge.socket});
  idle.on('error',()=>{});
  await once(idle,'connect');
  idle.write('arm ');
  let start,resume;
  const started=new Promise(resolve=>{start=resolve});
  h.status=()=>new Promise(resolve=>{resume=resolve;start()});
  const pending=reject(client.arm(id));
  await started;
  await bridge.close();
  await pending;
  resume(state());
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(h.mutations,[]);
  assert.deepEqual(bridge.events(),[]);
  assert.equal(fs.existsSync(dirname(bridge.socket)),false);
  idle.destroy();
});

test('hung preflight times out without authorizing a late write',{timeout:6000},async t=>{
  const {h,bridge,client}=await setup(t);
  let resume;
  h.status=()=>new Promise(resolve=>{resume=resolve});
  await reject(client.arm(id));
  resume(state());
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(h.mutations,[]);
  assert.deepEqual(bridge.events(),[]);
});
