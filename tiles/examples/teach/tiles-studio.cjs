'use strict';
// The visible panel and the controlled game live in separate offline browsers.
// Only the game runner can acquire a screenshot or move its private mouse.
const {chromium}=require('playwright');
const path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const {createCoach}=require('./tiles-coach.cjs');
const {openSurface}=require('./tiles-surface.cjs');
const {saveReplay}=require('../../src/tile-replay-file.cjs');
const {renderJournal}=require('./tiles-journal.cjs');
const decide=(...args)=>require('./tiles-model.cjs').decideOne(...args);
const address='https://tiles-practice.invalid/';
async function openStudio({headless=true,seed,decideOne=decide,replayHome=fs.realpathSync(os.homedir()),
  file=path.join(fs.realpathSync(os.homedir()),'.reflexloop-chroma.json')}={}){
  const browser=await chromium.launch({headless});
  let stopped=false,coach,closeTask;
  function close(){
    return closeTask??=(async()=>{
      stopped=true;
      await coach?.close().catch(()=>{});
      await browser.close().catch(()=>{});
    })();
  }
  try{
    const context=await browser.newContext({offline:true,serviceWorkers:'block',
      acceptDownloads:false,viewport:headless?{width:1280,height:850}:null});
    const page=await context.newPage();
    const html=fs.readFileSync(path.join(__dirname,'tiles-studio.html'),'utf8');
    let served=false;
    await context.route('**/*',route=>{
      const req=route.request();
      if(!served&&req.isNavigationRequest()&&req.frame()===page.mainFrame()&&req.url()===address){
        served=true;
        return route.fulfill({contentType:'text/html; charset=utf-8',body:html});
      }
      return route.abort();
    });
    context.on('page',extra=>{if(extra!==page)void extra.close().catch(()=>{})});
    await page.exposeBinding('studioCommand',async(source,command)=>{
      if(stopped||!coach||source.page!==page||source.frame!==page.mainFrame()||page.url()!==address)return false;
      return coach.command(command).catch(()=>false);
    });
    await page.goto(address);
    if(!served||page.url()!==address)throw Error();
    page.on('framenavigated',frame=>{if(frame===page.mainFrame())void close()});
    page.once('close',()=>{void close()});
    browser.once('disconnected',()=>{void close()});
    const handle=await page.evaluateHandle(()=>{
      const h=window.tilePanel;delete window.tilePanel;
      if(!h)throw Error();
      return h;
    });
    const forward=(event,arg)=>{
      if(stopped||page.isClosed()||page.url()!==address)throw Error();
      return handle.evaluate((h,[name,data])=>h[name](data),[event,arg]);
    };
    coach=createCoach({openSurface,decideOne,seed,file,emit:s=>forward('render',s),
      saveJournal:rows=>saveReplay(replayHome,renderJournal(rows)),
      present:png=>forward('image',png.toString('base64'))});
    if(!await coach.start()||!coach.state().geometry)throw Error();
    return {page,close,browser};
  }catch{await close();throw Error('Studio unavailable')}
}
async function main(){
  if(process.argv.length!==3||!['--open','--check'].includes(process.argv[2]))throw Error();
  if(process.argv[2]==='--check'){
    const {model,version}=await require('./tiles-model.cjs').checkModel();
    console.log(JSON.stringify({model,version}));return;
  }
  const app=await openStudio({headless:false});
  const stop=()=>{void app.close()};
  process.once('SIGINT',stop);process.once('SIGTERM',stop);
  if(app.browser.isConnected())await new Promise(resolve=>app.browser.once('disconnected',resolve));
  await app.close();
}
if(require.main===module)main().catch(()=>{
  console.error('启动失败。请检查 Node、Chromium 或本机 Harness 配置。');process.exitCode=1;
});
module.exports={openStudio};
