'use strict';
// Explicit software check, one real DSH request on the previously approved
// synthetic A opening. No timing comparison, implicit retry or disk memory.
const {openStudio}=require('../examples/teach/tiles-studio.cjs');
const {checkModel}=require('../examples/teach/tiles-model.cjs');
const assert=require('node:assert/strict');
async function main(){
  assert(process.argv.length===3&&process.argv[2]==='--one-live-request');
  const model=await checkModel();
  const {page,close}=await openStudio({headless:true,seed:()=>1101});
  try{
    page.setDefaultTimeout(8000);
    const get=id=>page.textContent('#'+id);
    assert.equal(await get('count'),'0');
    assert.equal(await get('asked'),'0');
    await page.click('#model');await page.click('#yes');
    await page.waitForFunction(()=>document.querySelector('#asked').textContent==='1'&&
      !document.querySelector('#model').disabled,null,{timeout:130000});
    const record=await page.locator('#history li').count();
    const result={scope:'synthetic A opening · standalone integration check',...model,requests:Number(await get('asked')),
      imageDecision:record===1&&await page.locator('#history li .src').textContent()==='DeepSeek',
      success:await get('ok')==='1',storedInMemory:Number(await get('count'))};
    if(result.imageDecision)result.action=await page.locator('#history li code').textContent();
    console.log(JSON.stringify(result,null,2));
    if(!result.imageDecision||result.requests!==1||!result.success||!result.storedInMemory)process.exitCode=1;
  }finally{await close()}
}
main().catch(()=>{console.error('单步实机检查未完成。未自动重试。');process.exitCode=1});
