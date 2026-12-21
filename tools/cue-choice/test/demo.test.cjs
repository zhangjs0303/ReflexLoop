'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const os=require('node:os'),path=require('node:path'),fs=require('node:fs');
const {pathToFileURL}=require('node:url');
const {execFileSync}=require('node:child_process');
const {diagram}=require('../report.cjs');
let chromium;
try{({chromium}=require('playwright'));}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}

test('rebuild an offline, inspectable comparison from actual browser receipts',
  {skip:!chromium,timeout:60000},async t=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cue-views-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const json=path.join(dir,'actual.json'),html=path.join(dir,'report.html');
    const run=(script,...args)=>execFileSync(process.execPath,[require.resolve('../'+script+'.cjs'),...args],
      {timeout:35000,stdio:'pipe'});
    run('demo',json);
    run('report',json,html);
    const source=fs.readFileSync(html,'utf8'),data=JSON.parse(fs.readFileSync(json,'utf8'));
    assert.equal(diagram(data),source);
    assert.throws(()=>run('report',json,html));
    assert.equal(fs.readFileSync(html,'utf8'),source);
    for(const patch of [{trusted:false},{action:{op:'click',x:1,y:0}},
      {row:2},{checks:0},{before:data.steps[0].before},{after:data.steps[6].after},
      {cue:data.steps[6].cue},{route:'agent'},{decisions:1}]){
      const copy=structuredClone(data);
      Object.assign(copy.steps[5],patch);
      assert.throws(()=>diagram(copy));
    }
    const b=await chromium.launch({headless:true,args:['--disable-gpu','--disable-background-networking']});
    t.after(()=>b.close());
    const page=await b.newPage({offline:true,serviceWorkers:'block'});
    const url=pathToFileURL(html).href,problems=[];
    page.on('pageerror',e=>problems.push(e.message));
    page.on('request',r=>{if(r.url()!==url&&!r.url().startsWith('data:'))problems.push(r.resourceType());});
    await page.goto(url);
    for(const width of [320,1280]){
      await page.setViewportSize({width,height:960});
      assert.equal(await page.locator('.show').count(),2);
      const imgs=async selector=>page.locator(selector).evaluateAll(ns=>ns.map(n=>n.src));
      const [a,b]=await imgs('.list img'),[x,y]=await imgs('.cue img');
      assert.equal(a,b);assert.notEqual(x,y);
      await page.click('#hide');assert.equal(await page.locator('.cue img:visible').count(),0);
      await page.click('#hide');await page.check('#full');assert.equal(await page.locator('.zoom').count(),0);
      await page.uncheck('#full');
      for(let i=1;i<=8;i++){
        await page.locator('#cases button').nth(i).click();
        const s=data.steps[i-1];
        assert.match(await page.locator('.result').innerText(),new RegExp('第 '+s.row+' 行'));
        await page.evaluate(()=>Promise.all([...document.images].map(im=>im.decode())));
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      }
      await page.click('#duo');
    }
    assert.deepEqual(problems,[]);
  });
