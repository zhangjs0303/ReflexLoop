'use strict';
// Local owner controls in a dedicated offline Chromium context. The model
// side is an SDK client with strictly the three imported MCP capabilities.
const assert=require('node:assert/strict');
const {Client}=require('@modelcontextprotocol/sdk/client/index.js');
const {McpServer}=require('@modelcontextprotocol/sdk/server/mcp.js');
const {InMemoryTransport}=require('@modelcontextprotocol/sdk/inMemory.js');
const {registerSheetTools}=require('../src/sheet-tools.cjs');
const {openSheet}=require('../examples/teach/sheet-server.cjs');

let phase='startup';
async function verify(){
  const {page,host,close}=await openSheet({headless:true});
  page.setDefaultTimeout(4000);
  const client=new Client({name:'local-sheet-check',version:'1'});
  const server=new McpServer({name:'local-sheet-test',version:'1'});
  const idle={status:'idle',offerId:null,written:0,held:0};
  const raw='订单号\t城市\t品名\t数量\nA\tTestValue\tItemA\t1\nA\t\tItemB\t2';
  const click=id=>page.locator('#'+id).click();
  const cell=(i,j)=>page.locator('#grid button[data-r="'+i+'"][data-c="'+j+'"]');
  const status=()=>call('status');
  async function call(name,id,refused=false){
    const reply=await client.callTool({name:'reflexloop_sheet_'+name,arguments:id?{offerId:id}:{}});
    assert(!/[\u3400-\u9fff]/u.test(JSON.stringify(reply)));
    if(refused){
      assert.equal(reply.isError,true);
      assert.equal(reply.structuredContent,undefined);
      return;
    }
    assert(!reply.isError);
    const s=reply.structuredContent;
    assert.deepEqual(Object.keys(s).sort(),['held','offerId','status','written']);
    assert.deepEqual(reply.content,[{type:'text',text:JSON.stringify(s)}]);
    return s;
  }
  async function offer(){
    await click('delegate');
    const s=await status();
    assert.equal(s.status,'offered');
    assert(s.offerId && !s.held && !s.written);
    return s.offerId;
  }
  async function arm(){
    const ref=await offer();
    assert.deepEqual(await call('arm',ref),{...idle,status:'armed',offerId:ref});
    return ref;
  }
  async function checkDraft(filled){
    assert.equal(await page.textContent('#written'),filled?'3':'0');
    assert.equal(await page.textContent('#held'),filled?'1':'0');
    const expected=['西安',filled?'西安':'','上海',filled?'上海':'',filled?'上海':'','合肥','南京',''];
    assert.deepEqual(await page.locator('#grid button[data-c="3"]').allTextContents(),expected);
  }
  try{
    registerSheetTools(server,host);
    const [a,b]=InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a),client.connect(b)]);
    phase='owner privacy';
    assert.deepEqual(await status(),idle);
    for(const i of [0,1]){
      await cell(i,1).click();
      assert.deepEqual(await status(),idle);
    }
    await click('teach');
    assert.equal(await page.textContent('#written'),'1');
    assert.deepEqual(await status(),idle);
    await page.locator('#delegate').evaluate(b=>b.click());
    assert.deepEqual(await status(),idle);
    await click('apply');
    assert.equal(await page.textContent('#written'),'2');
    assert.deepEqual(await status(),idle);
    await click('arm');
    assert.deepEqual(await status(),idle);
    await click('next');
    await checkDraft(true);
    assert.deepEqual(await status(),idle);

    phase='a failed import cannot forward private counts from an earlier sheet';
    await arm();
    await click('import');
    await page.fill('#raw','single-column');
    await click('load');
    assert.deepEqual(await status(),{...idle,status:'held'});
    await click('back');
    phase='offer without arm';
    const observed=await offer();
    assert(await page.isDisabled('#demo'));
    assert(await page.isDisabled('#next'));
    await click('import');
    assert(await page.locator('#raw').evaluate(field=>field.readOnly));
    assert(await page.isDisabled('#load'));
    await page.keyboard.press('Escape');
    assert.equal((await status()).status,'canceled');
    phase='a late decision must not consume another owner offer';
    const newer=await offer();
    await call('arm',observed,true);
    await call('cancel',observed,true);
    assert.deepEqual(await status(),{...idle,status:'offered',offerId:newer});
    await click('cancel');
    await click('next');
    await checkDraft(false);
    phase='cancel';
    const old=await arm();
    const canceled=await call('cancel',old);
    assert(['canceled','idle'].includes(canceled.status));
    await click('next');
    await checkDraft(false);
    phase='owner interruption';
    const stopped=await arm();
    await page.keyboard.press('Escape');
    await call('arm',stopped,true);
    await click('next');
    await checkDraft(false);
    phase='authorized action';
    // Observe the real synthetic button sequence without modifying the host.
    const log=await page.evaluateHandle(()=>{
      const coords=[];
      document.addEventListener('click',event=>{
        if(!event.isTrusted && event.target.matches('#grid button'))
          coords.push([Number(event.target.dataset.r),Number(event.target.dataset.c)]);
      },true);
      return coords;
    });
    const id=await arm();
    await call('cancel',old,true);
    assert(await page.isDisabled('#demo'));
    assert.match(await page.textContent('#next'),/内置样例演示一次/);
    await page.locator('#next').evaluate(el=>el.click());
    await page.locator('#apply').evaluate(el=>el.click());
    assert.deepEqual(await status(),{...idle,status:'armed',offerId:id});
    await click('next');
    await checkDraft(true);
    assert.deepEqual(await status(),{...idle,status:'done',written:3,held:1});
    const taps=[[0,3],[1,3],[2,3],[3,3],[3,3],[4,3]];
    assert.deepEqual(await log.jsonValue(),taps);
    phase='one use';
    await call('arm',id,true);
    await click('next');
    await checkDraft(false);
    assert.deepEqual(await status(),idle);
    assert.deepEqual(await log.jsonValue(),taps);
    phase='fresh input only, including when the import dialog is already open';
    await log.dispose();
    const pendingInput=await offer();
    await click('import');
    assert(await page.isVisible('#entry-remaining'));
    await page.locator('#raw').evaluate((field,text)=>{field.value=text},raw);
    assert.equal((await call('arm',pendingInput)).status,'armed');
    assert.equal(await page.inputValue('#raw'),'');
    assert(await page.isDisabled('#load'));
    await page.locator('#raw').evaluate((field,text)=>{
      field.value=text;
      field.dispatchEvent(new Event('input',{bubbles:true}));
    },raw);
    assert(await page.isDisabled('#load'));
    assert.equal((await status()).status,'armed');
    await page.fill('#raw',raw.replace('TestValue','FreshInput'));
    assert.equal(await page.textContent('#load'),'载入并补格');
    await click('load');
    assert.equal(await cell(1,1).textContent(),'FreshInput');
    assert.deepEqual(await status(),{...idle,status:'done',written:1});
    assert.equal(await page.inputValue('#raw'),'');
    assert(await page.isHidden('#remaining'));
    await call('arm',pendingInput,true);

    phase='cancel with a partially filled dialog leaves only a manual import';
    const revoke=await arm();
    assert(await page.isDisabled('#next'));
    await click('import');
    await page.fill('#raw',raw);
    await call('cancel',revoke);
    assert.match(await page.textContent('#import-help'),/已取消/);
    assert.equal(await page.textContent('#load'),'载入表格');
    await click('load');
    assert.equal(await cell(1,1).textContent(),'');
    assert.deepEqual(await status(),idle);

    phase='hiding the page revokes the active dialog';
    const hiddenId=await arm();
    await click('import');
    await page.fill('#raw',raw);
    // Replay the visibility signal in the isolated document only. Do not
    // switch windows, read the clipboard or send keypresses to the desktop.
    await page.evaluate(()=>{
      Object.defineProperty(document,'hidden',{configurable:true,value:true});
      try{document.dispatchEvent(new Event('visibilitychange'))}
      finally{delete document.hidden}
    });
    assert.equal((await status()).status,'canceled');
    assert(await page.isHidden('#entry-remaining'));
    assert.match(await page.textContent('#import-help'),/已取消/);
    await call('arm',hiddenId,true);
    await click('load');
    assert.equal(await cell(1,1).textContent(),'');
    assert.deepEqual(await status(),idle);

    phase='a personal lesson cannot run on a built-in example';
    await click('forget');
    await cell(0,1).click();
    await cell(1,1).click();
    await click('teach');
    await click('demo');
    await arm();
    assert(await page.isDisabled('#next'));
    assert(await page.isDisabled('#demo'));
    await click('cancel');

    phase='provider time is deducted from the same visible deadline';
    await page.clock.install();
    const expired=await offer();
    await click('import');
    await page.clock.fastForward(55000);
    assert.equal((await call('arm',expired)).status,'armed');
    assert.match(await page.textContent('#remaining'),/^授权剩余 [1-5] 秒$/);
    assert.equal(await page.textContent('#entry-remaining'),await page.textContent('#remaining'));
    await page.fill('#raw',raw);
    await page.clock.fastForward(6000);
    assert.deepEqual(await status(),{...idle,status:'expired'});
    await call('arm',expired,true);
    await page.locator('#entry-remaining').waitFor({state:'hidden'});
    assert.match(await page.textContent('#import-help'),/已过期/);
    await click('load');
    assert.equal(await cell(1,1).textContent(),'');
    assert.equal(await page.textContent('#written'),'0');
    assert.deepEqual(await status(),idle);
    phase='closed page';
    const pending=await offer();
    await page.close();
    await call('arm',pending,true);
    await call('cancel',pending,true);
  }finally{
    await Promise.allSettled([client.close(),server.close()]);
    await close();
  }
  console.log('Offline sheet browser handoff OK. Owner privacy, fresh input, sample gating, six cell actions, cancellation, visible expiry and closed-page rejection checked.');
}
verify().catch(()=>{
  // Never print raw browser errors, tool arguments, table values or receipts.
  console.error('Offline sheet browser check failed during '+phase+'.');
  process.exitCode=1;
});
