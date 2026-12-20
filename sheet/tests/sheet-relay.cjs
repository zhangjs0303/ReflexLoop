'use strict';
// Offline integration check. Only the relay processes are real. The owner
// and its one paste are synthetic and stay in this process throughout.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {Client}=require('@modelcontextprotocol/sdk/client/index.js');
const {StdioClientTransport}=require('@modelcontextprotocol/sdk/client/stdio.js');
const {link}=require('../src/sheet-link.cjs');

const relay=path.resolve(__dirname,'../examples/teach/sheet-relay.cjs');
const offerId='43d70000-0022-4d4c-bb4d-000000000001';
const privateCell='SyntheticLocalCell';
const state=status=>({status,offerId,written:0,held:0});

async function session(socket,fn){
  const client=new Client({name:'sheet-relay-check',version:'1'});
  const transport=new StdioClientTransport({command:process.execPath,args:[relay,socket],stderr:'pipe'});
  let stderrBytes=0;
  transport.stderr.on('data',chunk=>{stderrBytes+=chunk.length});
  try{
    await client.connect(transport);
    assert(transport.pid);
    await fn(client);
  }finally{
    await client.close();
    assert.equal(transport.pid,null);
    assert.equal(stderrBytes,0);
  }
}

test('stdio probe exits before a fresh relay arms the same owner exactly once',{timeout:15000},async()=>{
  let current=state('offered'),arms=0;
  const host={
    privateCell,
    status:()=>current,
    arm(ref){
      if(ref!==offerId || current.status!=='offered')throw Error(privateCell);
      arms++;
      return current=state('armed');
    },
    cancel(){throw Error(privateCell)}
  };
  const bridge=await link(host,offerId);
  const {socket}=bridge;
  try{
    await session(socket,async client=>{
      const {tools}=await client.listTools();
      assert.deepEqual(tools.map(x=>x.name).sort(),['reflexloop_sheet_arm','reflexloop_sheet_cancel','reflexloop_sheet_status']);
      assert(![socket,offerId,privateCell].some(value=>JSON.stringify(tools).includes(value)));
    });
    assert.deepEqual(bridge.events(),[]);
    assert.deepEqual(host.status(),state('offered'));
    assert(fs.lstatSync(socket).isSocket());
    await session(socket,async client=>{
      for(const [op,args,stage] of [['status',{},'offered'],['arm',{offerId},'armed']]){
        const result=await client.callTool({name:'reflexloop_sheet_'+op,arguments:args});
        assert(!result.isError);
        assert.deepEqual(result.structuredContent,state(stage));
        assert.deepEqual(result.content,[{type:'text',text:JSON.stringify(state(stage))}]);
        assert(![socket,privateCell].some(value=>JSON.stringify(result).includes(value)));
      }
    });
    assert.equal(arms,1);
    assert.deepEqual(host.status(),state('armed'));
    assert.deepEqual(bridge.events(),['status','status','arm']);
    assert(fs.lstatSync(socket).isSocket());
  }finally{await bridge.close()}
  assert.equal(fs.existsSync(path.dirname(socket)),false);
  assert.deepEqual(host.status(),state('armed'));
});
