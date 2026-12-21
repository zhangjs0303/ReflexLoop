'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const source=readFileSync(require.resolve('../replay-demo.cjs'),'utf8');
let chromium;
try{({chromium}=require('playwright'));}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}

test('the silent drawing source exposes only its drawing function in either environment',()=>{
  const script={};
  runInNewContext(source,script);
  const api=require('../replay-demo.cjs');
  assert.deepEqual(Object.keys(api),['drawReplayDemo']);
  assert.deepEqual(Object.keys(script),Object.keys(api));
  assert.equal(script.drawReplayDemo.toString(),api.drawReplayDemo.toString());
});

test('the fifteen panels hold still, repeat pixel-for-pixel, and only wipe at a cut',
  {skip:!chromium},async t=>{
    const browser=await chromium.launch({headless:true,args:['--disable-gpu']});
    t.after(()=>browser.close());
    const page=await browser.newPage({offline:true,serviceWorkers:'block',acceptDownloads:false,
      viewport:{width:960,height:540}});
    const requests=[];
    await page.route('**/*',route=>{requests.push(route.request().url());return route.abort();});
    await page.setContent('<canvas width="960" height="540"></canvas>');
    await page.addScriptTag({content:source});
    const result=await page.evaluate(()=>{
      const c=document.querySelector('canvas'),ctx=c.getContext('2d',{willReadFrequently:true});
      const draw=ms=>{
        ctx.save();
        ctx.translate(5,10);ctx.globalAlpha=.4;
        const output=drawReplayDemo(ctx,ms);
        if(output!==undefined||ctx.getTransform().e!==5||ctx.globalAlpha!==.4)throw Error('drawing escaped');
        ctx.restore();
        return new Uint32Array(ctx.getImageData(0,0,c.width,c.height).data.buffer);
      };
      function same(a,b,left=0,right=c.width){
        for(let y=0;y<c.height;y++)for(let x=left;x<right;x++)
          if(a[c.width*y+x]!==b[c.width*y+x])return false;
        return true;
      }
      const snapshots=[],classes=[];
      let past;
      for(let i=0;i<15;i++){
        const start=i*2000,cut=draw(start),sweep=draw(start+150),fresh=draw(start+300);
        if(past&&(!same(cut,past)||!same(sweep,past,640)))throw Error('discontinuity at '+i);
        if(!same(sweep,fresh,0,320)||same(sweep,fresh))throw Error('wipe did not move at '+i);
        if(!same(fresh,draw(start+1200))||!same(fresh,draw(start+1999)))throw Error('drift at '+i);
        let code=snapshots.findIndex(frame=>same(frame,fresh));
        if(code<0){code=snapshots.length;snapshots.push(fresh);}
        classes.push(code);
        past=fresh;
      }
      if(!same(past,draw(30000)))throw Error('final frame');
      return classes;
    });
    assert.deepEqual(result,[0,1,2,0,1,2,0,1,2,0,1,3,0,1,2]);
    assert.deepEqual(requests,[]);
  });
