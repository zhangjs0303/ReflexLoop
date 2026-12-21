'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const source=readFileSync(require.resolve('../detail-demo.cjs'),'utf8');
const sequence=readFileSync(require.resolve('../screen-sequence.cjs'),'utf8');
const book=readFileSync(require.resolve('../transition-book.cjs'),'utf8');
let chromium;
try{({chromium}=require('playwright'));}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}

test('the detail source exposes a single drawing function and no scene metadata',()=>{
  const env={};
  runInNewContext(source,env);
  const api=require('../detail-demo.cjs');
  assert.deepEqual(Object.keys(api),['drawDetailDemo']);
  assert.deepEqual(Object.keys(env),Object.keys(api));
  assert.equal(env.drawDetailDemo.toString(),api.drawDetailDemo.toString());
});

test('a change in the ticket cost survives in the preview while coarse recognition misses it',
  {skip:!chromium,timeout:30000},async t=>{
    const browser=await chromium.launch({headless:true,args:['--disable-gpu','--disable-background-networking']});
    t.after(()=>browser.close());
    const page=await browser.newPage({offline:true,serviceWorkers:'block',acceptDownloads:false});
    const requests=[];
    await page.route('**/*',route=>{requests.push(route.request().url());return route.abort();});
    await page.setContent('<canvas width="960" height="540"></canvas><canvas width="128" height="72"></canvas>');
    for(const content of [book,sequence,source])await page.addScriptTag({content});
    const result=await page.evaluate(()=>{
      const [large,small]=document.querySelectorAll('canvas');
      const ctx=large.getContext('2d',{alpha:false,willReadFrequently:true});
      const thumb=small.getContext('2d',{alpha:false,willReadFrequently:true});
      thumb.imageSmoothingQuality='high';
      const seq=createScreenSequence(),events=[];
      let first,prior,paid;
      for(let ms=0;ms<30000;ms+=100){
        if(drawDetailDemo(ctx,ms)!==undefined)throw Error('metadata');
        thumb.drawImage(large,0,0,128,72);
        const {event}=seq.observe({atMs:ms,rgba:thumb.getImageData(0,0,128,72).data});
        if(event)events.push([event.id,event.atMs,event.verdict]);
        if(ms===4600)first=ctx.getImageData(0,0,960,540).data;
        if(ms===16600)prior=ctx.getImageData(0,0,960,540).data;
        if(ms===22600)paid=ctx.getImageData(0,0,960,540).data;
      }
      let count=0,strong=0;
      for(let k=0;k<paid.length;k+=4){
        const x=(k>>2)%960,y=Math.floor((k>>2)/960);
        let d=0;
        for(let c=k;c<k+4;c++){
          if(first[c]!==prior[c])throw Error('inconsistent first and third receipt');
          d=Math.max(d,Math.abs(prior[c]-paid[c]));
        }
        if(!d)continue;
        if(x<750||x>757||y<324||y>325)throw Error('unexpected change');
        if(d>=40&&x>=752)strong++;
        count++;
      }
      return {events,count,strong};
    });
    assert.deepEqual(requests,[]);
    assert.equal(result.count,16);
    assert.equal(result.strong,12);
    assert.deepEqual(result.events.map(e=>e[0]),[1,2,3,1,2,3,1,2,3,1,2,3,1,2,4]);
    assert.deepEqual(result.events[11],[3,22600,'hit']);
    assert.deepEqual(result.events[14],[4,28600,'miss']);
  });
