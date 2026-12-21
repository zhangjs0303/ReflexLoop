'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {pathToFileURL}=require('node:url');
const {record,render}=require('../switch-demo.cjs');
const {rgbPlane}=require('../sdk.cjs');
const {learnPair}=require('../switch-pixels.cjs');
const samples=path.resolve(__dirname,'../samples');
const source=fs.readFileSync(path.join(samples,'switch-demo.html'),'utf8');
const trace=JSON.parse(source.split('const {steps,pictures}=')[1].split(';\n')[0]);
let chromium;
try{({chromium}=require('playwright'));}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}
function verifyRun({steps,pictures}){
  const images=pictures.map(png=>rgbPlane(Buffer.from(png,'base64')));
  const pair=learnPair(...[steps[0].before,steps[0].after,steps[1].after].map(i=>images[i]));
  const expected=['BAA','AAA','ABA','ABA','ABB','BBB','BABB','BABB','BABA','BBAA'];
  assert.deepEqual(steps.map(s=>s.route),[...Array(3).fill('agent'),...Array(6).fill('local'),'none']);
  assert.deepEqual(steps.map(s=>s.status),['changed','changed','changed','already','changed',
    'changed','changed','already','changed','handoff']);
  assert.equal(steps[9].reason,'duplicate-switch-label');
  assert.deepEqual(steps.map(s=>s.scans),[0,1,0,0,0,1,1,0,0,1]);
  for(const [i,s] of steps.entries()){
    const first=images[s.before],last=images[s.after];
    assert.equal(pair.find(last).map(b=>b.state).join(''),expected[i]);
    assert.equal(s.reviews,Number(i<3));
    assert.equal(s.decisions,Number(i<3));
    assert.equal(s.grants,i===9?0:2);
    if(s.click){
      const box=pair.find(first).find(r=>s.click.x>=r.x&&s.click.x<r.x+r.width&&
        s.click.y>=r.y&&s.click.y<r.y+r.height);
      assert.equal(s.click.text,s.text);
      assert.equal(s.click.trusted,true);
      assert.ok(pair.verify(first,last,box));
    }else assert.ok(first.pixels.equals(last.pixels));
  }
}
test('the bundled replay is reproducible and each recorded dispatch flips only one matched pattern',()=>{
  verifyRun(trace);
  assert.equal(source,render(trace));
  const report=fs.readFileSync(path.join(samples,'switch-check.html'),'utf8');
  const images=[...report.matchAll(/data:image\/png;base64,([A-Za-z0-9+/=]+)/g)];
  const {steps,pictures}=trace;
  assert.equal(images.length,4);
  for(const [i,idx] of [steps[6].after,steps[0].before,steps[0].after,steps[1].after].entries()){
    assert.deepEqual(rgbPlane(Buffer.from(images[i][1],'base64')),rgbPlane(Buffer.from(pictures[idx],'base64')));
  }
});
test('live, isolated Apple Vision and browser input cope with changed order, an unseen row and duplicates',
  {skip:!chromium||process.platform!=='darwin',timeout:90000},async()=>verifyRun(await record()));
test('the ten requests display real event locations and no cursor for no-ops or handoff',
  {skip:!chromium,timeout:30000},async t=>{
    const browser=await chromium.launch({headless:true,args:['--disable-gpu','--disable-background-networking']});
    t.after(()=>browser.close());
    const page=await browser.newPage({offline:true,serviceWorkers:'block'});
    const url=pathToFileURL(path.join(samples,'switch-demo.html')).href,errors=[];
    page.on('request',r=>{if(r.url()!==url&&!r.url().startsWith('data:'))errors.push(r.resourceType());});
    page.on('pageerror',e=>errors.push(e.message));
    page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
    await page.goto(url);
    for(const width of [320,740,1240]){
      await page.setViewportSize({width,height:980});
      for(const [i,s] of trace.steps.entries()){
        await page.locator('nav button').nth(i).click();
        const state=await page.evaluate(async()=>{
          await Promise.all([...document.images].map(im=>im.decode()));
          const elem=id=>document.getElementById(id);
          const area=elem('after').getBoundingClientRect(),cur=elem('cursor').getBoundingClientRect();
          return {goal:elem('goal').textContent,clicks:Number(elem('clicks').textContent),
            xy:elem('cursor').hidden?null:[Math.round((cur.x+cur.width/2-area.x)/area.width*820),
              Math.round((cur.y+cur.height/2-area.y)/area.height*540)],
            fit:document.documentElement.scrollWidth<=innerWidth+1};
        });
        assert.ok(state.fit);
        assert.ok(state.goal.includes(s.text)&&state.goal.includes(s.on?'打开':'关闭'));
        assert.equal(state.clicks,Number(!!s.click));
        assert.deepEqual(state.xy,s.click?[s.click.x,s.click.y]:null);
      }
    }
    assert.deepEqual(errors,[]);
  });
