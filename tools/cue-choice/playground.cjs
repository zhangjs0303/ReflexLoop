'use strict';
// Optional local control panel. No web server or external client. A
// separate, offline browser owns only the isolated synthetic app.
const path=require('node:path'),fs=require('node:fs');
const {createHash}=require('node:crypto');
const {chromium}=require('playwright');
const {createPractice}=require('./practice.cjs');

function source(){
  const raw=fs.readFileSync(path.join(__dirname,'templates','playground.html'),'utf8').replace(/\r\n/g,'\n');
  const digest=createHash('sha256').update(raw.split('<script>')[1].split('</script>')[0]).digest('base64');
  return raw.replace('__HASH__',digest);
}
async function launch({headless=true,pixels=false,recordVideo}={}){
  if(recordVideo!==undefined&&(!headless||typeof recordVideo!=='string'||!recordVideo))throw Error('invalid-demo-output');
  const browser=await chromium.launch({headless,args:['--disable-background-networking','--disable-gpu',
    ...(headless?[]:['--window-size=1280,900'])]});
  let session,locked=false,closing=false,release;
  const closed=new Promise(resolve=>release=resolve);
  async function close(){
    if(closing)return closed;
    closing=true;
    try{
      while(locked)await new Promise(r=>setTimeout(r,25));
      await session?.close();
    }finally{await browser.close().catch(()=>{});release();}
  }
  try{
    const page=await browser.newPage({offline:true,serviceWorkers:'block',acceptDownloads:false,
      ...(recordVideo?{recordVideo:{dir:recordVideo,size:{width:1280,height:890}}}:{}),
      viewport:headless?{width:1280,height:890}:null});
    await page.route('**/*',r=>r.abort());
    page.on('popup',p=>p.close().catch(()=>{}));
    page.on('close',()=>close().catch(()=>{}));
    browser.on('disconnected',()=>close().catch(()=>{}));
    async function request({frame,page:sender},msg){
      if(locked||closing||sender!==page||frame!==page.mainFrame()||frame.url()!=='about:blank'||
        !msg||!['reset','preview','set'].includes(msg.op)||!['A','B','C'].includes(msg.panel))
        throw Error('sandbox-busy');
      locked=true;
      try{
        if(msg.op==='reset'){
          await session?.close();session=undefined;
          session=await createPractice({names:msg.names,pixels});
        }
        let event;
        if(msg.op==='set'){
          if(!session.names['ABC'.indexOf(msg.panel)].includes(msg.text))throw Error('unknown-label');
          event=await session.run({panel:msg.panel,text:msg.text,on:msg.on,
            notice:msg.notice===undefined?undefined:msg.notice?'show':'hide'});
        }
        const counters=session.counts();
        if(event&&(event.result.status==='inspect'||!event.correct&&event.events.length))return {event,counters,blocked:true};
        const preview=await session.preview(msg.panel,msg.op==='preview'?msg.notice:undefined);
        return {names:session.names,event,counters,pixels,...preview};
      }finally{locked=false;}
    }
    await page.exposeBinding('localPractice',request);
    await page.setContent(source());
    await page.waitForSelector('body[data-ready="true"]',{timeout:15000});
    return {page,closed,close};
  }catch(e){await close();throw e;}
}
if(require.main===module){
  const pixels=process.argv.length===3&&process.argv[2]==='--pixels';
  if(!pixels&&process.argv.length!==2)throw Error('Usage: node tools/cue-choice/playground.cjs [--pixels]');
  launch({headless:false,pixels}).then(async app=>{
    const stop=()=>app.close().catch(()=>{process.exitCode=1;});
    process.once('SIGTERM',stop);process.once('SIGINT',stop);
    await app.closed;
  }).catch(()=>{console.error('Could not open local preview. Check Playwright and Chromium.');process.exitCode=1;});
}
module.exports={launch};
