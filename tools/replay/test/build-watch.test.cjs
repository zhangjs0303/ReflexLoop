'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const fs=require('node:fs'),path=require('node:path');
const {pathToFileURL}=require('node:url');
const {render}=require('../build-watch.cjs');
const file=path.join(__dirname,'..','ReflexLoop-Watch.html');
let chromium;
try{({chromium}=require('playwright'));}
catch(e){if(process.env.REPLAY_VIEWER||e.code!=='MODULE_NOT_FOUND')throw e;}

test('Watch rebuilds the offline file with exactly the bundled scripts permitted',()=>{
  const html=fs.readFileSync(file,'utf8').replace(/\r\n/g,'\n');
  assert.equal(render(),html);
  const scripts=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>m[1]);
  assert.equal(scripts.length,9);
  const hashes=scripts.map(script=>"'sha256-"+createHash('sha256').update(script).digest('base64')+"'");
  const csp=html.match(/Content-Security-Policy" content="([^"]+)"/)?.[1];
  assert.equal(csp.split('; ').find(s=>s.startsWith('script-src ')),'script-src '+hashes.join(' '));
  for(const k of ['default','connect','frame','object'])assert.ok(csp.includes(k+"-src 'none'"));
  assert.doesNotMatch(html,/<(?:script|video|img|iframe|audio)\b[^>]+\bsrc\s*=|\b(?:fetch|XMLHttpRequest|WebSocket|sendBeacon|localStorage|sessionStorage|indexedDB)\b/i);
});

test('offline sample separates a correct ID with a changed cost from a later, suppressed forecast',
  {skip:!chromium,timeout:30000},async t=>{
    const browser=await chromium.launch({headless:true,args:['--disable-gpu','--disable-background-networking','--disable-sync','--host-resolver-rules=MAP * ~NOTFOUND']});
    t.after(()=>browser.close());
    const page=await browser.newPage({offline:true,acceptDownloads:true,viewport:{width:320,height:780}});
    const errors=[],url=pathToFileURL(file).href;
    page.on('pageerror',err=>errors.push(err.message));
    await page.route('**/*',route=>{
      if(route.request().url()===url)return route.continue();
      errors.push('unexpected network or file request');return route.abort();
    });
    await page.addInitScript(()=>{
      window.pickerCalls=0;
      Object.defineProperty(navigator,'mediaDevices',{value:{getDisplayMedia(){window.pickerCalls++;throw Error('unexpected picker');}}});
    });
    await page.clock.install({time:new Date(2024,0,1,11)});
    await page.clock.pauseAt(new Date(2024,0,1,11,0,1));
    await page.goto(url);
    const press=id=>page.evaluate(id=>document.getElementById(id).click(),id);
    const read=id=>page.locator('#'+id).textContent();
    await press('connect'); // An untrusted event must not even ask for a window.
    assert.equal(await page.getAttribute('body','data-mode'),'idle');
    await press('demo');
    await page.clock.runFor(22600);
    assert.equal(await read('current'),'03');
    assert.equal(await read('alertCount'),'1');
    assert.ok(await page.locator('#lastChange').isVisible());
    assert.equal(await read('next'),'—');
    await page.clock.runFor(6000);
    assert.equal(await read('alertCount'),'2');
    assert.equal(await read('eventsCount'),'15');
    await page.clock.runFor(1400);
    assert.equal(await read('samples'),'300');
    assert.equal(await read('outcome'),'3 次相符，1 次需核对');
    assert.match(await read('example'),/00:22\.6.*03/);
    assert.ok(await page.evaluate(()=>{
      const el=document.getElementById('review');
      return el.scrollHeight<=el.clientHeight+1&&document.documentElement.scrollWidth<=innerWidth;
    }));
    const [d]=await Promise.all([page.waitForEvent('download',{timeout:5000}),press('download')]);
    const data=[];
    for await(const part of await d.createReadStream())data.push(part);
    await d.delete();
    const r=JSON.parse(Buffer.concat(data).toString());
    assert.equal(r.source,'demo');
    assert.deepEqual(r.review,{forecasts:4,matched:3,changed:1,unjudged:10,
      example:{atMs:22600,from:2,expected:3,id:3,kind:'detail'}});
    await press('clear');
    assert.equal(await read('example'),'');
    assert.equal(await page.evaluate(()=>window.pickerCalls),0);
    assert.deepEqual(errors,[]);
  });
