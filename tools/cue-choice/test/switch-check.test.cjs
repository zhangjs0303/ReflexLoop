'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {pathToFileURL}=require('node:url');
const {openSwitches}=require('./switch-fixture.cjs');
const {checkSwitches,report}=require('../switch-check.cjs');
const {rgbPlane}=require('../sdk.cjs');
let chromium;
try{({chromium}=require('playwright'));}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}

async function series(app){
  const shot=()=>app.page.screenshot({type:'png',scale:'css'});
  const before=await shot();
  await app.page.mouse.click(685,110);
  const changed=await shot();
  await app.page.mouse.click(685,110);
  const restored=await shot();
  await app.layout(['语言设置','画面设置','音乐设置','音效设置'].map((text,i)=>({text,on:i%2===0})));
  return [before,changed,restored,await shot()];
}

test('the private four-image report reads real Mac OCR, strips filenames and preserves pixel alignment without scripts',
  {skip:process.platform!=='darwin'||!chromium,timeout:90000},async t=>{
    const app=await openSwitches();
    t.after(app.close);
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rl-switch-'));
    t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
    const pictures=await series(app);
    const files=pictures.map((png,i)=>{
      const f=path.join(dir,'private input '+i+'.png');
      fs.writeFileSync(f,png,{mode:0o600});
      return f;
    });
    const out=path.join(dir,'local review.html');
    const launch=path.join(__dirname,'..','switch-check.command');
    const summary=JSON.parse(execFileSync(launch,[...files,out],{timeout:45000,encoding:'utf8'}));
    assert.equal(summary.sampleRow,1);
    assert.equal(summary.currentRow,3);
    assert.deepEqual(summary.states,['B','A','B','A']);
    assert.equal(summary.requests,2);
    assert.equal(fs.statSync(out).mode&0o777,0o600);
    const html=fs.readFileSync(out,'utf8');
    assert.ok(!html.includes(dir));
    assert.doesNotMatch(html,/private input|<script|unsafe-inline|合成画面/);
    assert.match(html,/default-src 'none'/);
    const assets=[...html.matchAll(/data:image\/png;base64,([A-Za-z0-9+/=]+)/g)];
    assert.equal(assets.length,4);
    for(const [i,id] of [3,0,1,2].entries()){
      const bytes=Buffer.from(assets[i][1],'base64');
      // Finder and the test runner can use different versions of zlib.
      // Require original pixels and no optional PNG chunks.
      assert.ok(rgbPlane(bytes).pixels.equals(rgbPlane(pictures[id]).pixels));
      const tags=[];
      for(let off=8;off<bytes.length;off+=bytes.readUInt32BE(off)+12){
        tags.push(bytes.toString('ascii',off+4,off+8));
      }
      assert.deepEqual(tags,['IHDR','IDAT','IEND']);
    }
    const page=await app.page.context().browser().newPage({offline:true,serviceWorkers:'block',javaScriptEnabled:false});
    const url=pathToFileURL(out).href,errors=[];
    await page.route('**/*',route=>route.request().url()===url?route.continue():route.abort());
    page.on('request',r=>{if(r.url()!==url&&!r.url().startsWith('data:'))errors.push(r.resourceType());});
    page.on('console',msg=>{if(msg.type()==='error')errors.push(msg.text());});
    await page.goto(url);
    assert.match(await page.innerText('h1'),/第 1 行.*音乐设置/);
    assert.deepEqual(await page.locator('tbody bdi').allTextContents(),['语言设置','画面设置','音乐设置','音效设置']);
    assert.deepEqual(await page.locator('tbody .state').allTextContents(),summary.states);
    assert.deepEqual(await page.locator('.history .state').allTextContents(),['A','B','A']);
    for(const width of [320,768,1280]){
      await page.setViewportSize({width,height:900});
      assert.equal(await page.locator('.mark:visible').count(),14);
      const actual=await page.evaluate(()=>{
        const image=document.querySelector('.present img').getBoundingClientRect();
        return [...document.querySelectorAll('.present .mark:not(.caption)')].map(el=>{
          const area=el.getBoundingClientRect();
          return [Math.round((area.x-image.x)*820/image.width),Math.round((area.y-image.y)*540/image.height),
            Math.round(area.width*820/image.width),Math.round(area.height*540/image.height)];
        });
      });
      assert.deepEqual(actual,(await app.read()).map(r=>[r.x,r.y,r.width,r.height]));
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      await page.check('#raw');
      assert.equal(await page.locator('.mark:visible').count(),0);
      await page.uncheck('#raw');
    }
    assert.deepEqual(errors,[]);
    await assert.rejects(checkSwitches(...files,out),/invalid-output/);
    assert.equal(fs.readFileSync(out,'utf8'),html);
    const blocked=path.join(dir,'blocked.html');
    const [a,b,,d]=files;
    await assert.rejects(checkSwitches(a,b,b,d,blocked),/switch-not-restored/);
    assert.ok(!fs.existsSync(blocked));
    const alias=path.join(dir,'alias.png');
    fs.symlinkSync(a,alias);
    await assert.rejects(checkSwitches(alias,b,a,d,blocked));
    assert.ok(!fs.existsSync(blocked));
  });

test('weak or missing text cannot produce a report and recognized markup stays literal',
  {skip:!chromium,timeout:30000},async t=>{
    const app=await openSwitches();
    t.after(app.close);
    const [a,b,c]=await series(app);
    const images=[a,b,c,a];
    const read=confidence=>()=>({width:820,height:540,lines:['<script>&"__NAME__','two','three'].map((text,i)=>({
      text,x:44,y:66+160*i,width:340,height:90,confidence
    }))});
    await assert.rejects(report(images,read(.89)),/weak-switch-ocr/);
    await assert.rejects(report(images,()=>({width:820,height:540,lines:[]})),/switch-count-mismatch/);
    const {summary,html}=await report(images,read(.95));
    assert.equal(summary.requests,1);
    assert.equal(summary.hits,1);
    assert.doesNotMatch(html,/<script/);
    assert.match(html,/&lt;script&gt;&amp;&quot;__NAME__/);
    assert.match(html,/0\.950/);
  });
