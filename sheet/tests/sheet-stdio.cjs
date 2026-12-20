'use strict';
const {Client}=require('@modelcontextprotocol/sdk/client/index.js');
const {StdioClientTransport}=require('@modelcontextprotocol/sdk/client/stdio.js');
const assert=require('node:assert/strict'),path=require('node:path');
async function run(){
  const client=new Client({name:'owned-grid',version:'1.0.0'});
  const transport=new StdioClientTransport({command:process.execPath,
    args:[path.resolve(__dirname,'../examples/teach/sheet-server.cjs'),'--headless'],stderr:'pipe'});
  try{
    await client.connect(transport);
    const {tools}=await client.listTools();
    assert.deepEqual(tools.map(x=>x.name).sort(),['reflexloop_sheet_arm','reflexloop_sheet_cancel','reflexloop_sheet_status']);
    const state=await client.callTool({name:'reflexloop_sheet_status',arguments:{}});
    assert.deepEqual(state.structuredContent,{status:'idle',offerId:null,held:0,written:0});
    const denied=await client.callTool({name:'reflexloop_sheet_arm',arguments:{offerId:require('node:crypto').randomUUID()}});
    assert.equal(denied.isError,true);
    console.log('Stdio browser host: listed three tools, idle at start, invalid offer rejected');
  }finally{
    await client.close();
    assert.equal(transport.pid,null);
  }
}
run().catch(e=>{console.error(e.message);process.exitCode=1});
