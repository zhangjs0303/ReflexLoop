'use strict';
// Functional UI checks on fixed, approved synthetic openings only. The
// model stub waits for cancellation and never supplies an action.
const {openStudio}=require('../examples/teach/tiles-studio.cjs');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const seed=b=>({A:1101,B:1201,C:1301})[b];
async function session(file,body){
  const calls=[],faults=[];
  const app=await openStudio({file,seed,decideOne:(bytes,patterns,signal)=>{
    calls.push({length:bytes.length,count:patterns.length});
    return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('stopped')),{once:true}));
  }});
  const p=app.page;
  p.on('pageerror',()=>faults.push('page error'));
  p.on('request',r=>{if(!r.url().startsWith('data:'))faults.push('external request')});
  p.setDefaultTimeout(12500);
  const click=k=>p.locator('#'+k).click();
  const wait=(id,text)=>p.waitForFunction(([id,text])=>document.getElementById(id).textContent===text,[id,text]);
  const count=async id=>Number(await p.textContent('#'+id));
  async function idle(){
    await p.waitForFunction(()=>!document.getElementById('model').disabled);
  }
  async function tap(r,c){
    const b=await p.locator('#screen').boundingBox();
    await p.mouse.click(b.x+b.width*(236+88*(c-1))/1000,b.y+b.height*(184+88*(r-1))/850);
  }
  async function confirm(k){
    await click(k);await click('yes');
  }
  try{
    await p.waitForFunction(()=>document.getElementById('screen').naturalWidth===1000);
    assert.equal(await count('count'),0);
    assert.equal(await count('asked'),0);
    assert(await p.locator('#one').isDisabled());
    await body({p,calls,click,wait,idle,count,tap,confirm});
    assert.deepEqual(faults,[]);
  }finally{await app.close()}
}
test('fresh start, manual pointer demonstration, consent, close and explicit load in a new browser',{timeout:55000},async t=>{
  const dir=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'tiles-check-'));
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
  const file=path.join(dir,'tile.json');
  await session(file,async({p,calls,click,wait,idle,count,tap,confirm})=>{
    await click('load');await wait('title','还没有存档');
    await click('model');await click('back');assert.equal(calls.length,0);
    await tap(2,6);assert(await p.locator('#pick').isVisible());
    await p.keyboard.press('Escape');assert(!await p.locator('#pick').isVisible());
    await tap(2,6);await tap(3,6);await wait('title','学会了一种排列');
    assert.equal(await count('ok'),1);assert.equal(await count('count'),1);
    assert.equal(await count('cleared'),7);
    assert.equal(await p.textContent('#history code'),'B6 → C6');
    assert(!fs.existsSync(file));await click('save');await click('back');assert(!fs.existsSync(file));
    await confirm('save');await wait('title','已保存到本机');
    const doc=JSON.parse(fs.readFileSync(file,'utf8'));
    assert.deepEqual(doc,{version:1,scope:'reflexloop.match3',patterns:[{d:[-1,0],p:[0,-1],q:[0,-2]}]});
    await click('one');await wait('local','1');await idle();
    assert.equal(await p.locator('#history code').first().textContent(),'A1 → A2');
    assert.equal(await count('asked'),0);assert.equal(calls.length,0);
    await confirm('forget');await wait('count','0');assert(fs.existsSync(file));
  });
  const saved=fs.readFileSync(file);
  await session(file,async({p,calls,click,wait,idle,count,confirm})=>{
    await click('load');await wait('title','已载入经验');
    assert.equal(await count('ok'),0);assert.equal(await count('count'),1);
    for(const [b,expected] of [['B','E4 → F4'],['C','F6 → F5']]){
      await p.locator('[data-board='+b+']').click();
      await wait('tag',b+'　/　经验冻结');await idle();
      assert.equal(await count('ok'),0);await click('one');
      await wait('local','1');await idle();
      assert.equal(await p.textContent('#history code'),expected);
      assert.equal(await count('count'),1);assert.equal(await count('asked'),0);
      assert.deepEqual(fs.readFileSync(file),saved);
    }
    for(const width of [1280,900,390,320]){
      await p.setViewportSize({width,height:850});
      assert(await p.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1));
    }
    await click('remove');await click('back');assert.deepEqual(fs.readFileSync(file),saved);
    await confirm('remove');await wait('title','已删除本机存档');
    assert(!fs.existsSync(file));assert.equal(await count('count'),1);
    assert.equal(calls.length,0);
  });
});

test('model needs a real confirmation and stop invalidates pending work',{timeout:20000},async()=>{
  await session('',async({p,calls,click,wait,count,confirm})=>{
    await p.evaluate(()=>document.getElementById('model').click());
    assert(!await p.locator('dialog').isVisible());
    const src=await p.getAttribute('#screen','src');
    await confirm('model');await wait('asked','1');
    await p.waitForTimeout(50);await p.keyboard.press('Escape');
    await wait('title','已经停下');
    assert.equal(calls.length,1);assert.equal(calls[0].count,0);
    assert.equal(await p.getAttribute('#screen','src'),src);
    assert.equal(await count('ok'),0);assert.equal(await count('count'),0);
  });
});
