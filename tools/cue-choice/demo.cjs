'use strict';
// node demo.cjs [NEW.json] — offline synthetic demonstration only.
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {createCuePageRouter}=require('./page.cjs');
const {width,height,scope,goal,center,mount,comparePNGs,highlighted,schedule}=require('./test/canvas-fixture.cjs');

async function isolatedPage(browser){
  const page=await browser.newPage({offline:true,serviceWorkers:'block',acceptDownloads:false,
    viewport:{width,height},deviceScaleFactor:1});
  await page.route('**/*',route=>route.abort());
  return page;
}

// The teacher is a deterministic comparison of two PNGs on a separate
// blank page, in a separate browser context. No row ids or live app handle.
function scriptedTeacher(decoder){
  return async function decide({cue,png},{signal}){
    signal.throwIfAborted();
    return decoder.evaluate(comparePNGs,{cue:cue.toString('base64'),png:png.toString('base64')});
  };
}

async function demonstrate(browser){
  const decoder=await isolatedPage(browser),page=await isolatedPage(browser);
  await page.setContent('<!doctype html><style>body{margin:0}canvas{display:block}</style>'+
    '<canvas width="224" height="288"></canvas>');
  await page.evaluate(mount);
  const steps=[];
  let panel,receipt;
  const router=createCuePageRouter({
    page,context:'offline-canvas',reversibleSurface:true,authority:()=> 'isolated-session',
    async epoch({page,signal}){
      signal.throwIfAborted();
      return page.evaluate(()=>window.epoch);
    },
    async awaitChoice({page,signal}){
      // Advance the simulated environment. No mouse or keyboard event.
      signal.throwIfAborted();
      await page.evaluate(rows=>window.showList(rows),panel.rows);
    },
    async permit({action,signal}){
      signal.throwIfAborted();
      // Every row is equally authorized, including distractors.
      return action.op==='click'&&action.x>=0&&action.x<width&&action.y>=48&&action.y<height;
    },
    decide:scriptedTeacher(decoder),
    async checkOutcome({cue,before,after,action,signal}){
      signal.throwIfAborted();
      assert.equal(receipt,undefined);
      const lit=await page.evaluate(highlighted);
      const {x,y}=action;
      const presses=await page.evaluate(()=>window.mouseLog);
      const trusted=require('node:util').isDeepStrictEqual(presses,
        ['mousedown','mouseup','click'].map(type=>[type,true,x,y]));
      const raster=await page.screenshot({type:'png',scale:'css',caret:'initial'});
      signal.throwIfAborted();
      receipt={cue:cue.toString('base64'),before:before.toString('base64'),after:after.toString('base64'),
        action:{...action},trusted,row:lit[0]+1};
      return trusted&&lit.length===1&&lit[0]===panel.row&&raster.equals(after);
    }
  });
  try{
    for(const item of schedule()){
      const index=steps.length+1;
      panel=item;receipt=undefined;
      await page.evaluate(id=>window.showCue(id),panel.rows[panel.row]);
      const start=router.counts();
      const turn=await router.run({scope,goal,allowLocal:true,timeoutMs:12000,dispatchWithinMs:8000});
      const end=router.counts();
      const decisions=end.decisions-start.decisions,checks=end.outcomeChecks-start.outcomeChecks;
      const {route,status,shadowAccepted}=turn;
      console.log(index,status,route,'teacher calls',decisions,'checks',checks,
        shadowAccepted?'shadow accepted':'',status==='selected'?'':turn.reason);
      assert.equal(status,'selected');
      assert.ok(turn.dispatched&&receipt.trusted);
      assert.equal(await page.evaluate(()=>window.epoch),index*3);
      assert.deepEqual([checks,decisions],[1,Number(route==='agent')]);
      assert.deepEqual(receipt.action,center(item.row));
      steps.push({index,status,route,shadowAccepted,decisions,checks,...receipt});
    }
    assert.ok(steps.slice(0,5).filter(s=>s.shadowAccepted).length>=2);
    assert.equal(steps[5].before,steps[6].before);
    assert.notEqual(steps[5].cue,steps[6].cue);
    assert.notEqual(steps[6].before,steps[7].before);
    for(const step of steps.slice(5))assert.equal(step.route,'local');
    const {completed,localCompleted,decisions,outcomeChecks}=router.counts();
    const totals={completed,localCompleted,decisions,checks:outcomeChecks};
    console.log('Total',completed,'completed,',localCompleted,'local,',decisions,
      'scripted teacher calls,',outcomeChecks,'checks.');
    return {steps,totals};
  }finally{router.close();}
}

async function main(args){
  if(args.length>1||args.length===1&&!/\.json$/i.test(args[0]))throw Error('Usage: node demo.cjs [NEW.json]');
  const [out]=args;
  if(out&&fs.existsSync(out))throw Error('Output already exists. Choose a new JSON file.');
  const {chromium}=require('playwright');
  const browser=await chromium.launch({headless:true,args:['--disable-gpu','--disable-background-networking']});
  console.log('Offline synthetic Canvas. Scripted teacher. No live model or speed comparison.');
  try{
    const report=await demonstrate(browser);
    if(out)fs.writeFileSync(out,JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});
  }finally{await browser.close();}
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{
  console.error(e.message);process.exitCode=1;
});
