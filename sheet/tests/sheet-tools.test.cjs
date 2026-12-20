'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Client}=require('@modelcontextprotocol/sdk/client/index.js');
const {McpServer}=require('@modelcontextprotocol/sdk/server/mcp.js');
const {InMemoryTransport}=require('@modelcontextprotocol/sdk/inMemory.js');
const {registerSheetTools}=require('../src/sheet-tools.cjs');

const prefix='reflexloop_sheet_';
const current='43d70000-0022-4d4c-bb4d-000000000001';
const stale='43d70000-0022-4d4c-bb4d-000000000002';
const args={offerId:current};
const state=(status,offerId=current,written=0,held=0)=>({status,offerId,written,held});
const privateText='PrivateCellValue';

async function connect(t,host) {
  const client=new Client({name:'sheet-client',version:'1'});
  const server=new McpServer({name:'sheet-server',version:'1'});
  t.after(()=>Promise.allSettled([server.close(),client.close()]));
  registerSheetTools(server,host);
  const [a,b]=InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a),client.connect(b)]);
  const call=(op,params={})=>client.callTool({name:prefix+op,arguments:params});
  return {call,client};
}
function ok(out,data) {
  assert(!out.isError);
  assert.deepEqual(out.structuredContent,data);
  assert.deepEqual(out.content,[{type:'text',text:JSON.stringify(data)}]);
}
function rejected(out) {
  assert.equal(out.isError,true);
  assert.equal(out.structuredContent,undefined);
  assert(!JSON.stringify(out).includes(privateText));
}

test('in-memory client sees only three capabilities and a four-field receipt',async t=>{
  let live=state('offered');
  const mutations=[];
  const {client,call}=await connect(t,{
    async status(...input){assert.deepEqual(input,[]);return live;},
    async arm(...input){mutations.push(['arm',...input]);return live=state('armed');},
    async cancel(...input){mutations.push(['cancel',...input]);return live=state('canceled',null);}
  });
  const {tools}=await client.listTools();
  assert.deepEqual(tools.map(tool=>tool.name).sort(),['arm','cancel','status'].map(n=>prefix+n));
  for(const tool of tools){
    const read=tool.name===prefix+'status';
    assert.equal(tool.annotations.readOnlyHint,read);
    assert.equal(tool.annotations.openWorldHint,false);
    assert.equal(tool.inputSchema.additionalProperties,false);
    assert.deepEqual(Object.keys(tool.inputSchema.properties),read?[]:['offerId']);
    assert.equal(tool.outputSchema.additionalProperties,false);
    assert.deepEqual(tool.outputSchema.required.sort(),['held','offerId','status','written']);
  }
  ok(await call('status'),live);
  rejected(await call('arm',{offerId:stale}));
  ok(await call('arm',args),state('armed'));
  rejected(await call('arm',args));
  rejected(await call('cancel',{offerId:stale}));
  ok(await call('cancel',args),state('canceled',null));
  rejected(await call('cancel',args));
  for(const x of ['idle','expired','held','done','canceled']){
    live=state(x,current,0,500);
    ok(await call('status'),live);
    rejected(await call('arm',args));
    rejected(await call('cancel',args));
  }
  live=state('done',null,500);
  ok(await call('status'),live);
  assert.deepEqual(mutations,[['arm',current],['cancel',current]]);
});

test('reject extra keys, non-v4 IDs, missing IDs and unsupported operations before touching the host',async t=>{
  let calls=0;
  const {call}=await connect(t,{status(){calls++;return state('offered');}});
  for (const op of ['arm','cancel']) {
    for (const id of [null,1,{},[current],privateText,current.replace('4d4c','1d4c'),'00000000-0000-0000-0000-000000000000'])
      rejected(await call(op,{offerId:id}));
    rejected(await call(op,{}));
    rejected(await call(op,{...args,[privateText]:privateText}));
    rejected(await call(op,{...args,code:privateText}));
  }
  rejected(await call('status',args));
  rejected(await call('status',{[privateText]:privateText}));
  rejected(await call('submit',args));
  rejected(await call('paste',args));
  assert.equal(calls,0);
});

test('private errors and malformed receipts cannot leak through text, structured data or host hooks',async t=>{
  let touches=0,reply;
  const hook=()=>{touches++;return privateText;};
  const {call}=await connect(t,{
    async status(){return reply();},
    async arm(){throw Error(privateText);},
    async cancel(){return {...state('held'),[privateText]:privateText};}
  });
  const good=state('offered');
  let error;
  for (const item of [
    null,undefined,[good],{...good,held:-1},{...good,written:501},{...good,written:0.5},
    {...good,held:'2'},{...good,status:privateText},{...good,offerId:privateText},
    {...good,[privateText]:privateText},{...good,toJSON:hook},{...good,[Symbol()]:privateText},
    Object.defineProperty({...good},'extra',{value:privateText}),
    Object.defineProperty({...good},'status',{get:hook}),
    Object.assign(Object.create({privateText}),good)
  ]){
    reply=()=>item;
    const res=await call('status');
    rejected(res);
    if(!error)error=res;
    assert.deepEqual(res,error);
  }
  assert.equal(touches,0);
  reply=()=>{throw Error(privateText);};
  assert.deepEqual(await call('status'),error);
  reply=()=>good;
  assert.deepEqual(await call('arm',args),error);
  assert.deepEqual(await call('cancel',args),error);
  ok(await call('status'),good);
});

test('only one arm can be in flight and stale host replies are not forwarded',async t=>{
  let proceed,entered,count=0;
  const wait=new Promise(resolve=>{proceed=resolve;});
  const started=new Promise(resolve=>{entered=resolve;});
  const {call}=await connect(t,{
    status(){return state('offered');},
    async arm(){count++;entered();await wait;return state('armed',stale);},
    async cancel(){return state('canceled',null);}
  });
  const first=call('arm',args);
  await started;
  rejected(await call('arm',args));
  ok(await call('cancel',args),state('canceled',null));
  proceed();
  const out=await first;
  rejected(out);
  assert(!JSON.stringify(out).includes(stale));
  assert.equal(count,1);
});
