'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {pathToFileURL}=require('node:url');
const {record,render}=require('../word-route.cjs');
const {rgbPlane}=require('../sdk.cjs');
let chromium;
try{({chromium}=require('playwright'));}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}
test('a visual habit, live cropped OCR and the original teacher stay separate on a real Canvas',
  {skip:process.platform!=='darwin'||!chromium,timeout:120000},async t=>{
    const trace=await record();
    assert.equal(trace.steps.length,10);
    const decode=i=>rgbPlane(Buffer.from(trace.pictures[i],'base64'));
    for(const s of trace.steps){
      const a=decode(s.list),b=decode(s.result);
      assert.equal(a.width,480);assert.equal(a.height,480);
      assert.equal(s.x,240);assert.equal(s.y%80,40);
      const top=s.y-40,end=s.y+40;
      assert.ok(top>=80&&end<=a.height);
      assert.ok(a.pixels.subarray(0,3*top*480).equals(b.pixels.subarray(0,3*top*480)));
      assert.ok(a.pixels.subarray(3*end*480).equals(b.pixels.subarray(3*end*480)));
      assert.equal(b.pixels.readUIntBE(3*(s.y*480+s.x+180),3),0x8bd5fa);
    }
    const html=render(trace),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'rl-word-'));
    t.after(()=>fs.rmSync(tmp,{force:true,recursive:true}));
    const file=path.join(tmp,'words.html');
    fs.writeFileSync(file,html,{mode:0o600});
    const browser=await chromium.launch({headless:true,args:['--disable-gpu','--disable-background-networking']});
    t.after(()=>browser.close());
    const page=await browser.newPage({offline:true,serviceWorkers:'block'});
    const url=pathToFileURL(file).href,errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{if(r.url()!==url&&!r.url().startsWith('data:'))errors.push(r.resourceType());});
    await page.goto(url);
    const buttons=page.locator('nav button');
    assert.equal(await buttons.count(),10);
    for(const width of [320,760,1280]){
      await page.setViewportSize({width,height:900});
      for(const [i,s] of trace.steps.entries()){
        await buttons.nth(i).click();
        const state=await page.evaluate(async()=>{
          await Promise.all([...document.images].map(img=>img.decode()));
          const get=id=>document.getElementById(id);
          const area=get('result').getBoundingClientRect(),p=get('point').getBoundingClientRect();
          return {label:get('word').textContent,values:['calls','reused','scans','checks'].map(k=>Number(get(k).textContent)),
            x:Math.round((p.x+p.width/2-area.x)*480/area.width),y:Math.round((p.y+p.height/2-area.y)*480/area.height),
            fits:document.documentElement.scrollWidth<=innerWidth+1};
        });
        assert.deepEqual(state,{label:s.label,values:[s.calls,s.reused,s.scans,s.checks],x:s.x,y:s.y,fits:true});
      }
    }
    assert.deepEqual(errors,[]);
  });
