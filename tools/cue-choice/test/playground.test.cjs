'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
let launch;
try{({launch}=require('../playground.cjs'));}catch(e){if(process.env.REPLAY_VIEWER||e.code!=='MODULE_NOT_FOUND'||!e.message.includes("'playwright'"))throw e;}
test('offline playground drives new browser events, suspends, resumes and accepts a free request', {
  skip:!launch,timeout:90000
},async t=>{
  const control=await launch({headless:true});
  t.after(()=>control.close());
  const p=control.page,alerts=[];
  p.setDefaultTimeout(7500);
  p.on('pageerror',e=>alerts.push(e.message));
  p.on('request',r=>{if(!r.url().startsWith('data:'))alerts.push('unexpected request');});
  async function click(key){
    await p.locator('#'+key).click();
    await p.waitForSelector('#reset:enabled');
    await p.locator('#frame').evaluate(image=>image.decode());
  }
  const info=k=>p.locator('#'+k).textContent();
  for(let i=1;i<=11;i++){
    await click('next');
    assert.equal(await p.locator('#log li').count(),i);
    assert.equal(await info('reads'),i<=3?'2':'0');
    assert.equal(await info('taps'),[5,8].includes(i)?'0':'1');
    assert.equal(await p.locator('#marker').isHidden(),[5,8].includes(i));
    if(i===8)assert.match(await info('phase'),/SUSPENDED/);
    if(i===9){
      assert.match(await info('detail'),/Mint/);
      assert.match(await info('phase'),/ACTIVE/);
    }
  }
  await click('lang');
  assert.match(await info('summary'),/7 \/ 11/);
  await click('B');
  await p.selectOption('#target','Mail');await click('off');
  assert.match(await info('title'),/Local/);assert.equal(await info('taps'),'1');
  await click('off');assert.equal(await info('taps'),'0');
  await click('notice');await click('on');
  assert.match(await info('phase'),/SUSPENDED/);assert.equal(await info('taps'),'0');
  await click('notice');await p.selectOption('#target','Push');await click('off');
  assert.match(await info('phase'),/ACTIVE/);
  assert.match(await info('detail'),/Push/);
  await click('edit');await p.fill('#n0','Test, Test, A, B');await click('save');
  assert.match(await info('warning'),/counts/);
  await p.fill('#n0','Web, Data, Code, Ops');await click('save');
  assert.equal(await p.locator('#log li').count(),0);assert.match(await info('next'),/Web/);
  await click('next');assert.match(await info('phase'),/OBSERVED/);
  await click('reset');assert.match(await info('phase'),/COLD/);
  for(const width of [1280,850,375]){
    await p.setViewportSize({width,height:860});
    assert.ok(await p.evaluate(()=>document.body.scrollWidth<=innerWidth));
  }
  assert.deepEqual(alerts,[]);
});
