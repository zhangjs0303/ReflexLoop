'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {render}=require('../variant-report.cjs');
let chromium;
try{({chromium}=require('playwright'));}catch(err){if(err.code!=='MODULE_NOT_FOUND')throw err;}
const pagePath=path.resolve(__dirname,'../samples/variants.html');
const html=readFileSync(pagePath,'utf8').replace(/\r\n/g,'\n');
const sample=()=>JSON.parse(html.split('const data=')[1].split(';\n')[0]);

test('the recorded choices contain only the fixture, bind the click receipts and reproduce the offline page',()=>{
  assert.equal(render(sample()),html);
  for(const edit of [
    d=>{d.steps[9].before=d.steps[0].before;},
    d=>{d.steps[9].x++;},
    d=>{d.steps[9].taps[2].trusted=false;},
    d=>{d.steps[9].route='agent';},
    d=>{d.steps[9].path='untrusted';},
    d=>{d.steps[9].after=d.steps[9].before;},
    d=>{d.steps[9].target='</script>';}
  ]){
    const trial=sample();edit(trial);
    assert.throws(()=>render(trial));
  }
});

test('the two local choices in the offline page share a list and differ in both cue and actual input',
  {skip:!chromium,timeout:60000},async t=>{
    const b=await chromium.launch({headless:true,args:['--disable-gpu','--disable-background-networking']});
    t.after(()=>b.close());
    const p=await b.newPage({offline:true,serviceWorkers:'block',acceptDownloads:false});
    const url=pathToFileURL(pagePath).href,errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    await p.route('**/*',r=>{if(r.request().url()===url)return r.continue();errors.push('request');return r.abort();});
    await p.goto(url);
    for(const width of [1440,390,320]){
      await p.setViewportSize({width,height:850});
      assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
    }
    assert.equal(await p.locator('#steps button').count(),12);
    const current=()=>p.evaluate(async()=>{
      const cue=document.querySelector('#cue'),choice=document.querySelector('#choice');
      await Promise.all([cue.decode(),choice.decode()]);
      return {cue:cue.src,choice:choice.src,at:document.querySelector('#xy').textContent,
        lens:document.querySelector('#lens').hidden,tag:document.querySelector('#mode').textContent};
    });
    await p.click('#before');
    const a=await current();
    await p.click('#next');
    const b2=await current();
    assert.ok(a.choice===b2.choice&&a.cue!==b2.cue);
    assert.deepEqual([a.tag,b2.tag,a.at,b2.at],['本地选择','本地选择','(480, 270)','(480, 436)']);
    assert.ok(!b2.lens);
    await p.click('#after');
    assert.ok((await current()).choice!==b2.choice);
    await p.click('#next');assert.ok((await current()).lens);
    await p.click('#next');assert.equal((await current()).tag,'本地选择');
    await p.click('#compare');assert.equal((await current()).at,'(480, 104)');
    assert.deepEqual(errors,[]);
  });

test('isolated Mac OCR and actual Canvas input recover both names at never-clicked positions',
  {skip:process.platform!=='darwin'||!chromium,timeout:90000},async()=>{
    const trace=await require('../variant-demo.cjs').run();
    assert.ok(render(trace).includes('<!doctype html>'));
    assert.deepEqual(trace.steps.map(s=>[s.route,s.mode,s.target,s.y]),sample().steps.map(s=>[s.route,s.mode,s.target,s.y]));
  });
