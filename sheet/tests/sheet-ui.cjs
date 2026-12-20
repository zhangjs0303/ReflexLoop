// Isolated headless UI checks. Never access the OS clipboard or the network.
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {pathToFileURL}=require('node:url');
const {chromium}=require('playwright');
const {render}=require('../examples/teach/build-sheet.cjs');
const tabs=require('../src/tab-text.js');
async function check(){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'local-grid-'));
  const dest=path.join(dir,'private.html');
  fs.writeFileSync(dest,render());
  if(process.argv[2])assert.equal(fs.readFileSync(process.argv[2],'utf8'),render());
  const url=pathToFileURL(dest).href;
  const browser=await chromium.launch({headless:true});
  try{
    const ctx=await browser.newContext({offline:true,serviceWorkers:'block',viewport:{width:1280,height:820}});
    const p=await ctx.newPage(),issues=[];
    p.setDefaultTimeout(4500);
    p.on('pageerror',e=>issues.push(e.message));
    p.on('request',r=>{if(r.url()!==url&&!r.url().startsWith('blob:'))issues.push('Unexpected request')});
    await p.goto(url);
    const click=id=>p.locator('#'+id).click();
    const cell=(r,c)=>p.locator('button[data-r="'+r+'"][data-c="'+c+'"]');
    const val=(r,c)=>cell(r,c).textContent();
    const counts=async(w,h)=>assert.deepEqual(await p.locator('.slot strong').allTextContents(),[String(w),String(h)]);
    const enter=async s=>{
      await click('import');
      await p.fill('#raw',s);
      await click('load');
    };
    const teach=async()=>{
      await cell(0,1).click();await cell(1,1).click();await click('teach');
    };
    assert.equal(await p.locator('h1').count(),1);
    await counts(0,0);await teach();await counts(1,0);
    await click('apply');await counts(2,1);
    assert.equal(await val(2,1),'杭州');assert.equal(await val(4,1),'成都');assert.equal(await val(7,1),'');
    await click('undo');assert.equal(await val(2,1),'');assert.equal(await val(1,1),'杭州');
    await click('arm');await click('next');await counts(3,1);
    assert.equal(await val(1,3),'西安');assert.equal(await val(4,3),'上海');assert.equal(await val(7,3),'');
    await p.locator('#notes button').first().click();
    assert.equal(await cell(7,3).evaluate(b=>b===document.activeElement),true);
    const [download]=await Promise.all([p.waitForEvent('download'),click('save')]);
    const exported=tabs.parse(fs.readFileSync(await download.path(),'utf8'));
    assert.equal(exported.rows[7][3],'');assert.equal(exported.rows[4][3],'上海');
    assert.deepEqual(exported.headers,['品名','数量','订单号','城市']);
    for(const width of [1920,1280,920,650,390,375,320]){
      await p.setViewportSize({width,height:800});
      await p.waitForFunction(()=>{
        const box=document.querySelector('#viewport').getBoundingClientRect();
        const target=document.querySelector('button.filled').getBoundingClientRect();
        return target.left>=box.left-1&&target.right<=box.right+1;
      });
      assert(await p.evaluate(()=>document.body.scrollWidth<=innerWidth+1));
    }
    await p.setViewportSize({width:1300,height:900});
    await click('next');await counts(0,0);assert.equal(await val(1,3),'');
    await click('arm');await p.keyboard.press('Escape');await click('next');await counts(0,0);
    await click('arm');await enter('a\tb\nx\ty');await counts(0,0);
    assert.match(await p.textContent('#guide'),/列名不一致/);
    await click('demo');await click('arm');await enter('x\ty\n1\t=7');
    assert.match(await p.textContent('#warning'),/静态文本/);await click('back');
    await click('next');await counts(0,0);
    const raw='城市\t订单号\t品名\t数量\n江口\t01\t<img src=x>\t1\n\t01\t测试\t2\n\t02\t原样\t0';
    await click('arm');await enter(raw);await counts(1,1);
    assert.equal(await val(1,0),'江口');assert.equal(await val(2,0),'');
    assert.equal(await p.locator('img').count(),0);
    assert.equal(await p.inputValue('#raw'),'');
    await click('next');
    // Mutate a different cell then restore it on the final simulated tap.
    await p.evaluate(()=>{
      const grid=document.querySelector('table');
      let presses=0;
      grid.addEventListener('click',e=>{
        if(e.isTrusted||++presses!==6)return;
        const unrelated=grid.querySelector('td button');
        const old=unrelated.textContent;unrelated.textContent='changed';unrelated.textContent=old;
      });
    });
    await click('apply');await counts(0,0);assert.equal(await val(1,3),'');
    assert.match(await p.textContent('#guide'),/未写入/);
    await click('apply');await counts(3,1);
    await click('reset');assert.equal(await p.locator('tbody').count(),0);
    await enter('编号\t接收人\n001\t\n001\t\n001\t测试');
    await cell(2,1).focus();await p.keyboard.press('Enter');await cell(1,1).click();
    await click('teach');await click('apply');assert.equal(await val(0,1),'测试');
    await click('reset');assert(!await p.evaluate(()=>document.body.textContent.includes('接收人')&&document.querySelector('table').textContent));
    assert.deepEqual(issues,[]);
    console.log('Offline UI: teach, cascade, refusal, undo, rerouting, conflict, export, layout, mutation and keyboard checks passed.');
  }finally{await browser.close();fs.rmSync(dir,{recursive:true,force:true})}
}
check().catch(e=>{console.error(e);process.exitCode=1});
