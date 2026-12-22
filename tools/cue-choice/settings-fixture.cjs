'use strict';
// Local sandbox only. Browser state and event history stay on the scoring
// side. No app-specific layout, target or state is passed to the learner.
const {chromium}=require('playwright');
const {createPixelPage}=require('./sdk.cjs');
const {createWebMarkLabels}=require('./web-mark-labels.cjs');
const {createSwitchPilot}=require('./switch-pilot.cjs');
const {textKey}=require('./switch-map.cjs');
const assert=require('node:assert/strict');
const {markup,defaults,mount}=require('./settings-view.cjs');
async function openSettings(config=defaults){
  assert.ok(Array.isArray(config)&&config.length===3);
  for(const [i,panel] of config.entries()){
    assert.equal(panel.length,[4,3,4][i]);
    for(const [text,on] of panel){assert.ok(textKey(text).length<=16);assert.equal(typeof on,'boolean');}
  }
  const browser=await chromium.launch({headless:true,args:['--disable-gpu','--disable-background-networking']});
  try{
    const page=await browser.newPage({offline:true,serviceWorkers:'block',viewport:{width:900,height:570},deviceScaleFactor:1});
    await page.route('**/*',r=>r.abort());
    await page.setContent(markup);
    const control=await page.evaluateHandle(mount,config);
    const read=()=>control.evaluate(o=>o.read());
    let visit=1,freeze;
    function release(){freeze?.abort();freeze=undefined;}
    async function render(){
      await page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())));});
    }
    await render();
    const host=createPixelPage({page,context:'isolated-controls',reversibleSurface:true,
      authority:()=> 'private-local-preview',authorize:async()=>String((await read()).version)});
    const labels=createWebMarkLabels({page,selector:'main section > label'});
    async function permit({inventory,action,operation}){
      const {rows,blocked}=await read();
      const valid=!blocked&&inventory?.length===rows.length&&rows.every((r,i)=>r.available&&
        ['x','y','width','height','text'].every(k=>r[k]===inventory[i][k]));
      const allowed=valid&&(!action||rows.some(r=>r.x+r.width/2===action.x&&r.y+r.height/2===action.y));
      return {allowed,uniformPolarity:true,verifiedMarks:valid,sameMarkFamily:valid,
        ...(operation?{allowObservation:valid}:{})};
    }
    // A local test double, outside the learner. A real agent supplies its
    // own state reader. If checked is available, prefer reading it directly.
    async function nativeReader({text}){
      const {rows}=await read(),found=rows.filter(r=>r.text===text);
      if(found.length!==1)return {op:'stop'};
      return {op:'observed',text,on:found[0].on};
    }
    function connect({readState=nativeReader,pixelOCR,edgeTolerance=false,learnFromPeers=false,memory,lockedReturns=false}={}){
      assert.equal(typeof lockedReturns,'boolean');
      const returnLease=lockedReturns?()=>freeze&&{visit,signal:freeze.signal}:undefined;
      const recognize=pixelOCR===undefined?labels:require('./pixel-labels.cjs').createPixelLabels({recognize:pixelOCR});
      return createSwitchPilot({host,recognize,pairedMarks:true,watchVisit:()=>visit,returnLease,permit,readState,edgeTolerance,learnFromPeers,memory});
    }
    return {page,host,connect,read,labels,permit,nativeReader,
      async show(i){
        assert.ok([0,1,2].includes(i));release();
        const current=++visit;
        await control.evaluate((o,n)=>o.show(n),i);await render();
        // This fixture has no network, timers or animations. The owner
        // serializes requests and is the only external source of changes.
        if(current===visit)freeze=new AbortController();
      },
      async notice(on=true){release();await control.evaluate((o,value)=>o.notice(value),on);await render();},
      async close(){release();host.close();await browser.close();}};
  }catch(e){await browser.close();throw e;}
}
module.exports={openSettings,defaults};
