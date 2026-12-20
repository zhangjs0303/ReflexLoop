'use strict';
// Offline SDK client and real local draft session. The owner supplies synthetic
// TSV. Cell acknowledgments are in memory, with no browser or language model.
const assert=require('node:assert/strict');
const {Client}=require('@modelcontextprotocol/sdk/client/index.js');
const {McpServer}=require('@modelcontextprotocol/sdk/server/mcp.js');
const {InMemoryTransport}=require('@modelcontextprotocol/sdk/inMemory.js');
const {create}=require('../../src/sheet-practice.js');
const {registerSheetTools}=require('../../src/sheet-tools.cjs');

const lesson='订单号\t城市\t备注\n示例单\t云城\t样品甲\n示例单\t\t样品乙';
const pasted=[
  '城市\t备注\t订单号',
  '海城\t甲批\t新单甲','\t乙批\t新单甲','\t丙批\t新单甲',
  '\t丁批\t新单乙',
  '江城\t戊批\t新单丙','\t己批\t新单丙','南城\t庚批\t新单丙'
].join('\n');

async function run(){
  const session=create();
  const client=new Client({name:'local-sheet-client',version:'1'});
  const server=new McpServer({name:'local-sheet-host',version:'1'});
  registerSheetTools(server,session.remote);
  const [a,b]=InMemoryTransport.createLinkedPair();
  async function call(op,offerId,refused=false){
    const result=await client.callTool({name:'reflexloop_sheet_'+op,
      arguments:offerId?{offerId}:{}});
    for(const value of (lesson+'\n'+pasted).split(/[\n\t]/u).filter(Boolean))
      assert(!JSON.stringify(result).includes(value));
    assert.equal(!!result.isError,refused);
    if(refused)return;
    const data=result.structuredContent;
    assert.deepEqual(Object.keys(data).sort(),['held','offerId','status','written']);
    assert.deepEqual(result.content,[{type:'text',text:JSON.stringify(data)}]);
    return data;
  }
  async function armNext(){
    session.offer(); // Only the owner can offer or teach a draft.
    const {status,offerId}=await call('status');
    assert.equal(status,'offered');
    assert.equal((await call('arm',offerId)).status,'armed');
    return offerId;
  }
  try {
    await Promise.all([server.connect(a),client.connect(b)]);
    session.load(lesson);
    session.teach({group:'订单号',column:'城市',from:0,to:1,approve:true});
    const canceled=await armNext();
    assert.equal((await call('cancel',canceled)).status,'canceled');
    const noTap=()=>assert.fail('Unexpected draft action');
    session.load(pasted,undefined,noTap);
    assert.equal(session.output(),pasted);

    // Withhold just the final receipt. Even the first staged edit must vanish.
    await armNext();
    let seen=0;
    session.load(pasted,undefined,()=>++seen<4);
    assert.equal(seen,4);
    assert.equal((await call('status')).status,'held');
    assert.equal(session.output(),pasted);

    const id=await armNext();
    await call('cancel',canceled,true);
    let view;
    const taps=[];
    const result=session.load(pasted,snapshot=>{view=snapshot;},(row,col,value,rev)=>{
      if (view.revision!==rev || session.inspect().revision!==rev ||
          view.sheet.rows[row]?.[col]!==value) return false;
      taps.push([row,col]);
      return true;
    });
    assert.deepEqual(taps,[[0,0],[1,0],[1,0],[2,0]]);
    assert.equal(session.output(),pasted.replace('\n\t乙批','\n海城\t乙批').replace('\n\t丙批','\n海城\t丙批'));
    assert.deepEqual(result.holds.map(h=>h.reason),['boundary','conflict']);
    const summary=await call('status');
    assert.deepEqual(summary,{status:'done',offerId:null,written:2,held:2});
    await call('arm',id,true);
    session.load(pasted,undefined,noTap);
    assert.equal(session.output(),pasted);
    return {written:summary.written,held:summary.held,acknowledgedTaps:taps.length,
      canceledPasteUnchanged:true,missingTapUnchanged:true,singleUse:true};
  } finally {
    session.clear();
    await Promise.allSettled([client.close(),server.close()]);
  }
}
module.exports={run};
if(require.main===module)run().then(summary=>console.log(JSON.stringify(summary)))
  .catch(()=>{console.error('Sheet handoff check failed.');process.exitCode=1;});
