'use strict';
// Integration check on an isolated Canvas. No external pages or model calls.
// The scripted teacher can compare only the two PNGs it is given.
const {test}=require('node:test');
const assert=require('node:assert/strict');
let chromium;
try{({chromium}=require('playwright'));}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}

const {width,height,scope,goal,center,mount,comparePNGs,highlighted,schedule}=require('./canvas-fixture.cjs');

test('two cues before byte-identical lists drive two distinct trusted local Canvas clicks',
  {skip:!chromium,timeout:45000},async t=>{
    const {createCueRouter}=require('../index.cjs');
    const {rgbPlane}=require('../sdk.cjs');
    const browser=await chromium.launch({headless:true,args:['--disable-gpu','--disable-background-networking']});
    t.after(()=>browser.close());
    const page=await browser.newPage({offline:true,serviceWorkers:'block',acceptDownloads:false,
      viewport:{width,height},deviceScaleFactor:1});
    await page.route('**/*',route=>route.abort());
    await page.setContent('<!doctype html><style>body{margin:0}canvas{display:block}</style>'+
      '<canvas width="224" height="288"></canvas>');
    await page.evaluate(mount);
    let version=0,round,phase;
    const capture=async({signal})=>{
      signal.throwIfAborted();
      const png=await page.screenshot({type:'png',scale:'css',caret:'initial'});
      signal.throwIfAborted();
      return {png,version};
    };
    const host={
      context:'canvas',sessionKey:'isolated-session',reversibleSurface:true,guardedInput:true,capture,
      async next(pinned,{signal}){
        assert.equal(phase,'cue');
        assert.deepEqual(pinned,await capture({signal}));
        round.cue=Buffer.from(pinned.png);
        // Simulate the environment's screen transition. No input is sent.
        await page.evaluate(rows=>window.showList(rows),round.rows);
        version++;phase='list';
        const current=await capture({signal});
        round.before=Buffer.from(current.png);
        return current;
      },
      async act(pin,action,{signal,commit}){
        assert.equal(phase,'list');
        assert.deepEqual(pin,await capture({signal}));
        signal.throwIfAborted();
        round.action={...action};
        assert.equal(commit(),true);
        await page.mouse.click(action.x,action.y);
        version++;phase='receipt';
        return capture({signal});
      }
    };
    const router=createCueRouter({host,
      async decide(view,{signal}){
        round.calls++;
        signal.throwIfAborted();
        const {cue,png,...description}=view;
        assert.deepEqual(description,{width,height,goal});
        assert.deepEqual(rgbPlane(cue),rgbPlane(round.cue));
        assert.deepEqual(rgbPlane(png),rgbPlane(round.before));
        return page.evaluate(comparePNGs,{cue:cue.toString('base64'),png:png.toString('base64')});
      },
      async checkOutcome(view){
        const {signal,...receipt}=view;
        assert.equal(phase,'receipt');
        const current=await capture({signal});
        assert.deepEqual(receipt,{cue:round.cue,before:round.before,after:current.png,action:round.action,goal});
        const lit=await page.evaluate(highlighted);
        round.checks++;
        return lit.length===1&&lit[0]===round.row;
      }
    });
    const records=[],cases=schedule();
    for(const item of cases){
      round={...item,calls:0,checks:0};
      await page.evaluate(id=>window.showCue(id),item.rows[item.row]);
      version++;phase='cue';
      const turn=await router.run({scope,goal,allowLocal:true,timeoutMs:12000,dispatchWithinMs:8000});
      assert.equal(turn.status,'selected',JSON.stringify(turn));
      assert.equal(round.checks,1);
      assert.equal(round.calls,Number(turn.route==='agent'));
      assert.deepEqual(round.action,center(item.row));
      const {x,y}=round.action;
      assert.deepEqual(await page.evaluate(()=>window.mouseLog),
        ['mousedown','mouseup','click'].map(name=>[name,true,x,y]));
      assert.equal(version,3*(records.length+1));
      records.push({...round,turn});
    }
    assert.ok(records.slice(0,5).filter(r=>r.turn.shadowAccepted).length>=2);
    assert.deepEqual(records[5].before,records[6].before);
    assert.ok(!records[5].cue.equals(records[6].cue));
    assert.ok(!records[6].before.equals(records[7].before));
    for(const r of records.slice(5))assert.deepEqual([r.turn.route,r.calls],['local',0]);
  });
