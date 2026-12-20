'use strict';
// A locally rendered sheet with an MCP transport. No CDP endpoint, file
// chooser or external sites. Only the owner can teach and offer a new paste.
const {chromium}=require('playwright');
const {McpServer}=require('@modelcontextprotocol/sdk/server/mcp.js');
const {StdioServerTransport}=require('@modelcontextprotocol/sdk/server/stdio.js');
const {registerSheetTools}=require('../../src/sheet-tools.cjs');
const {render}=require('./build-sheet.cjs');

async function openSheet({headless=true}={}){
  const browser=await chromium.launch({headless});
  try{
    const ctx=await browser.newContext({serviceWorkers:'block',acceptDownloads:false,offline:true,viewport:{width:1300,height:860}});
    const page=await ctx.newPage();
    // Playwright fulfills this URL from local memory exactly once.
    const address='https://local-sheet.invalid/';
    let launched=false;
    const html=render({bridge:true});
    await ctx.route('**/*',r=>{
      const req=r.request();
      if(!launched&&req.url()===address&&req.isNavigationRequest()&&req.frame()===page.mainFrame()){
        launched=true;
        return r.fulfill({status:200,contentType:'text/html; charset=utf-8',body:html});
      }
      return r.abort();
    });
    ctx.on('page',q=>{if(q!==page)void q.close().catch(()=>{})});
    await page.goto(address);
    if(!launched||page.url()!==address)throw Error('Unexpected document');
    // Owner exports to clipboard manually. A managed Playwright download
    // would disappear on session close, so the visible UI omits that control.
    const bridge=await page.evaluateHandle(()=>{
      document.getElementById('save').hidden=true;
      const api=globalThis.reflexSheetHandle;
      delete globalThis.reflexSheetHandle;
      if(!api||typeof api.status!=='function')throw Error('Missing host');
      return api;
    });
    let closed=false;
    const close=async()=>{
      if(closed)return;
      closed=true;
      await browser.close().catch(()=>{});
    };
    page.on('framenavigated',f=>{if(f===page.mainFrame())void close()});
    page.on('close',()=>{void close()});
    async function call(key,id,untilMs){
      if(closed||page.isClosed()||page.url()!==address)throw Error('Host closed');
      const out=await bridge.evaluate((api,[method,value,deadline])=>{
        if(deadline!==undefined&&(!Number.isSafeInteger(deadline)||Date.now()>=deadline))
          throw Error('Offer deadline passed');
        return api[method](value);
      },[key,id,untilMs]);
      if(closed||page.isClosed()||page.url()!==address)throw Error('Host changed');
      return out;
    }
    const host=Object.freeze({status:()=>call('status'),arm:(id,deadline)=>call('arm',id,deadline),cancel:id=>call('cancel',id)});
    return {page,browser,host,close};
  }catch(e){await browser.close();throw e}
}

async function stdio(mode){
  if(!['--open','--headless'].includes(mode)||process.argv.length!==3)
    throw Error('Choose an explicit browser mode');
  const ui=await openSheet({headless:mode==='--headless'});
  const server=new McpServer({name:'reflexloop-sheet',version:'1.0.0'});
  registerSheetTools(server,ui.host);
  let stopped=false;
  async function stop(){
    if(stopped)return;
    stopped=true;
    await ui.close();
    await server.close().catch(()=>{});
    process.stdin.pause();
  }
  server.server.onclose=()=>{void stop()};
  for(const sig of ['SIGTERM','SIGINT'])process.once(sig,()=>{void stop()});
  process.stdin.once('end',()=>{void stop()});
  ui.browser.once('disconnected',()=>{void stop()});
  try{await server.connect(new StdioServerTransport())}catch(e){await stop();throw e}
}
if(require.main===module)stdio(process.argv[2]).catch(()=>{
  console.error('Could not start the local sheet. Use --open for the owner interface or --headless for transport checks.');
  process.exitCode=1;
});
module.exports={openSheet};
