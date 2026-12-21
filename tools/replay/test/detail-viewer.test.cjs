'use strict';
// Offline acceptance checks. Read only the public UI and exported report.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {pathToFileURL}=require('node:url');
const viewer=path.resolve(process.env.REPLAY_VIEWER||path.join(__dirname,'..','ReflexLoop-Replay.html'));
const url=pathToFileURL(viewer).href;
let chromium;
try{({chromium}=require('playwright'));}
catch(err){if(process.env.REPLAY_VIEWER||err.code!=='MODULE_NOT_FOUND')throw err;}
const mode=(page,state)=>page.locator('body[data-mode="'+state+'"]').waitFor({state:'attached'});
const panel='#detailPanel',privateName='local-'+randomUUID();

// Keep the only difference inside one 8x8 tile. No cuts, audio or metadata.
function clip(file){
  execFileSync('ffmpeg',['-v','error','-nostdin','-f','lavfi','-i','color=black:s=960x540:r=10:d=1.6',
    '-vf',"drawbox=x=482:y=266:w=3:h=3:c=0x646464:t=fill:enable='gte(n,8)'",
    '-c:v','libvpx-vp9','-lossless','1','-threads','1','-g','8','-cpu-used','4','-pix_fmt','yuv420p',
    '-an','-map_metadata','-1',file],{timeout:20000});
}
async function read(page,source){
  const [download]=await Promise.all([page.waitForEvent('download'),page.locator('#download').click()]);
  const chunks=[];
  for await(const chunk of await download.createReadStream())chunks.push(chunk);
  const text=Buffer.concat(chunks).toString('utf8');
  assert.ok(!download.suggestedFilename().includes(privateName)&&!text.includes(privateName));
  await download.delete();
  assert.doesNotMatch(text,/data:(?:image|video)\/|blob:|file:\/\/|iVBORw0KGgo|[A-Za-z0-9+/]{512,}/i);
  const result=JSON.parse(text,(key,value)=>{
    assert.doesNotMatch(key,/^(?:file_?name|path|url|pixels?|rgb|rgba|png|image|thumbnail|base64|frameData)$/i);
    if(Array.isArray(value)&&value.length>256)assert.ok(!value.every(Number.isFinite),'numeric raster in export');
    return value;
  });
  assert.equal(result.source,source);
  assert.equal(result.complete,true);
  assert.equal(result.detailConflicts.length,1);
  return result;
}
async function layout(page,width){
  await page.setViewportSize({width,height:840});
  const overflow=await page.evaluate(()=>{
    const keys=['detailDemo','detailBefore','detailAfter','detailFirst','detailNow','detailNext'];
    const invalid=keys.filter(id=>{
      const r=document.getElementById(id).getBoundingClientRect();
      return !r.width||!r.height||r.left< -1||r.right>innerWidth+1;
    });
    if(document.documentElement.scrollWidth>innerWidth+1)invalid.push('body');
    return invalid;
  });
  assert.deepEqual(overflow,[]);
}
async function inspect(page){
  await page.locator(panel).waitFor();
  assert.equal(await page.locator('#future').getAttribute('data-stop'),'true');
  const different=await page.evaluate(()=>{
    const [a,b]=['detailBefore','detailAfter'].map(id=>{
      const c=document.getElementById(id);
      return c.getContext('2d').getImageData(0,0,c.width,c.height).data;
    });
    return a.length===b.length&&a.some((value,i)=>i%4!==3&&Math.abs(value-b[i])>=40);
  });
  assert.equal(different,true,'two distinct crops should be shown');
}
async function jump(page,button,atMs){
  await page.locator(button).click();
  await mode(page,'done');
  assert.equal(Number(await page.locator('#seek').inputValue()),atMs);
}
async function reset(page){
  await page.locator('#reset').click();
  await mode(page,'idle');
  assert.ok(await page.locator(panel).isHidden());
  assert.ok(await page.locator('#detailNext').isDisabled());
  assert.ok(await page.locator('#download').isDisabled());
}
test('offline replay catches a small difference before the large branch and within an uninterrupted shot',
  {skip:!chromium,timeout:90000},async t=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rl-detail-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const file=path.join(dir,privateName+'.webm');
    clip(file);
    const browser=await chromium.launch({headless:true,args:['--disable-gpu','--disable-background-networking',
      '--disable-sync','--host-resolver-rules=MAP * ~NOTFOUND']});
    t.after(()=>browser.close());
    const context=await browser.newContext({offline:true,acceptDownloads:true,serviceWorkers:'block'});
    const violations=[];
    await context.route('**/*',route=>{
      if(route.request().url()===url||/^(?:blob:|data:|about:blank$)/.test(route.request().url()))
        return route.continue();
      violations.push(route.request().resourceType());return route.abort();
    });
    await context.routeWebSocket('**/*',socket=>{violations.push('websocket');socket.close();});
    const page=await context.newPage();
    page.setDefaultTimeout(16000);
    context.on('page',()=>violations.push('popup'));
    page.on('pageerror',error=>violations.push(error.message));
    await page.goto(url);
    await mode(page,'done');
    await page.locator('#detailDemo').click();
    await mode(page,'done');
    await inspect(page);
    for(const width of [1440,390,320])await layout(page,width);
    const demo=await read(page,'detail');
    const [diff]=demo.detailConflicts;
    const ids=demo.events.map(e=>e.id);
    assert.equal(ids.length,15);
    assert.equal(ids[2],3);
    assert.equal(ids[11],3);
    assert.notEqual(ids[14],3);
    assert.equal(diff.id,3);
    assert.equal(diff.firstMs,demo.events[2].atMs);
    assert.equal(diff.atMs,demo.events[11].atMs);
    assert.equal(Number(await page.locator('#seek').inputValue()),diff.atMs);
    await jump(page,'#detailFirst',diff.firstMs);
    assert.ok(await page.locator(panel).isHidden(),'rewinding should not leak future detail evidence');
    assert.notEqual(await page.locator('#future').getAttribute('data-stop'),'true');
    await jump(page,'#detailNext',diff.atMs);
    await inspect(page);
    await jump(page,'#events [data-event="15"]',demo.events[14].atMs);
    await jump(page,'#detailNow',diff.atMs);
    assert.deepEqual(await read(page,'detail'),demo,'seeking cannot change any evidence');
    await reset(page);

    await page.locator('#file').setInputFiles(file);
    await mode(page,'idle');
    await page.locator('#scan').click();
    await mode(page,'done');
    const local=await read(page,'file');
    assert.deepEqual(local.events.map(e=>e.id),[1]);
    const [change]=local.detailConflicts;
    assert.equal(change.id,1);
    assert.equal(change.firstMs,local.events[0].atMs);
    assert.ok(Math.abs(change.atMs-800)<=100,'the marker appears at 800 ms');
    await jump(page,'#detailNext',change.atMs);
    await inspect(page);
    const light=()=>page.locator('#preview').evaluate(c=>c.getContext('2d').getImageData(483,267,1,1).data[0]);
    assert.ok(await light()>80);
    await jump(page,'#detailFirst',change.firstMs);
    assert.ok(await light()<10);
    assert.ok(await page.locator(panel).isHidden());
    await reset(page);
    await context.close();
    assert.deepEqual(violations,[]);
  });
