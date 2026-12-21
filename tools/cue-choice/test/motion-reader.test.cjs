'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {pathToFileURL}=require('node:url');
const {render}=require('../motion-reader.cjs');
const {encodePlane}=require('../sdk.cjs');
const artifact=path.join(__dirname,'..','Motion-Reader.html');

test('offline motion reader is reproducible and embeds the same paint probe',()=>{
  const html=render();
  assert.equal(fs.readFileSync(artifact,'utf8').replace(/\r\n?/g,'\n'),html);
  assert.match(html,/default-src 'none'/);
  assert.match(html,/function createPaintProbe\(base\)/);
  assert.doesNotMatch(html,/unsafe-inline|<script src=|localStorage|sessionStorage|indexedDB|fetch\(/);
  assert.ok(Buffer.byteLength(html)<80000);
});

let chromium;
try{({chromium}=require('playwright'));}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}
async function viewer(t){
  const browser=await chromium.launch({headless:true,args:['--disable-gpu','--disable-background-networking']});
  t.after(()=>browser.close());
  const page=await browser.newPage({offline:true,serviceWorkers:'block'});
  const url=pathToFileURL(artifact).href,unexpected=[];
  page.on('request',req=>{
    if(req.resourceType()==='media'&&req.url().startsWith('blob:'))return;
    if(req.url()!==url)unexpected.push(req.resourceType());
  });
  page.on('pageerror',e=>unexpected.push(e.message));
  page.on('console',msg=>{if(msg.type()==='error')unexpected.push(msg.text());});
  t.after(()=>assert.deepEqual(unexpected,[]));
  await page.goto(url);
  await page.waitForSelector('#report[data-state=match]',{timeout:5000});
  return page;
}
test('offline examples show a whole cycle and an out-of-band switch with no network traffic',
  {skip:!chromium,timeout:25000},async t=>{
    const page=await viewer(t);
    assert.equal(await page.textContent('#verified'),'3 / 3');
    assert.match(await page.textContent('#cycle'),/第 7 帧/);
    assert.equal(await page.textContent('#box'),'80 × 20 · 0.53%');
    await page.click('#surprise');
    assert.equal(await page.getAttribute('#report','data-state'),'exception');
    assert.match(await page.textContent('#title'),/第 8 帧/);
    assert.equal(await page.textContent('#verified'),'2 / 3');
    await page.click('#timeline .alert');
    assert.match(await page.textContent('#frame'),/第 8 帧/);
    await page.uncheck('#marks');
    const pixel=()=>page.evaluate(()=>document.querySelector('canvas').getContext('2d').getImageData(585,220,1,1).data[0]);
    assert.equal(await pixel(),186);
    await page.locator('#timeline button').first().click();
    assert.equal(await pixel(),23);
    for(const width of [320,840,1280]){
      await page.setViewportSize({width,height:780});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    }
    await page.click('#clear');
    assert.equal(await page.isVisible('#report'),false);
    assert.equal(await page.locator('#timeline button').count(),0);
  });

const width=32,height=16;
function make(points,w=width){
  const pixels=Buffer.alloc(3*w*height,50);
  for(const j of points)pixels[3*j]=255;
  return encodePlane({width:w,height,pixels}).png;
}
function files(frames){
  return frames.map((f,i)=>({name:'local-only-'+(i+1)+'.png',mimeType:'image/png',buffer:Buffer.isBuffer(f)?f:make(f)})).reverse();
}
test('local PNGs check the complete pattern, static pixels, rectangle bound, frame order and invalid inputs',
  {skip:!chromium,timeout:30000},async t=>{
    const page=await viewer(t);
    const inspect=async(frames,expected)=>{
      await page.setInputFiles('#files',files(frames));
      await page.waitForFunction(()=>!document.getElementById('actions').disabled);
      assert.doesNotMatch(await page.textContent('body'),/local-only-/);
      if(expected instanceof RegExp){
        assert.equal(await page.isVisible('#report'),false);
        assert.match(await page.innerText('#error'),expected);
        return;
      }
      assert.equal(await page.isVisible('#report'),true,await page.innerText('#error'));
      assert.equal(await page.getAttribute('#report','data-state'),expected);
    };
    const a=[],b=[34,36],sequence=[a,b,a,b,a];
    await inspect([a,a,b,a,b,b,a,b,a,b],'match');
    assert.match(await page.textContent('#cycle'),/第 7 帧/);
    assert.equal(await page.textContent('#verified'),'3 / 3');
    await inspect(sequence,'match');
    assert.equal(await page.textContent('#verified'),'—');
    await inspect([...sequence,[34]],'exception'); // pixels individually seen, combination new
    assert.match(await page.textContent('#reason'),/组成/);
    for(const point of [35,190]){ // static pixel inside the box and one outside it
      await inspect([...sequence,[...b,point],b],'exception');
      assert.match(await page.textContent('#title'),/第 6 帧/);
      assert.equal(await page.textContent('#verified'),'1 / 2');
    }
    for(const [point,state] of [[63,'match'],[64,'match'],[95,'exception']]){
      const phase=[0,point];
      await inspect([a,phase,a,phase,a],state);
    }
    const large=Array.from({length:65},(_,i)=>i);
    await inspect([a,large,a,large,a],'exception');
    assert.match(await page.textContent('#title'),/过多/);
    await inspect([a,b,[39],a,b],'undetermined');
    await inspect(Array(48).fill(a),'undetermined');
    await inspect([a,b,a,b],/5–48/);
    await inspect(Array(49).fill(a),/5–48/);
    await inspect([...sequence,make(a,width+1)],/尺寸/);
    const corrupt=make(a);
    corrupt[corrupt.length-1]^=1;
    await inspect([...sequence,corrupt],/校验/);
    await inspect([...sequence,Buffer.from('bad png')],/完整/);
  });

test('local video sampler seeks past a lead-in, marks the first extra change and releases the clip',
  {skip:!chromium,timeout:35000},async t=>{
    const {spawnSync}=require('node:child_process');
    const check=spawnSync('ffmpeg',['-hide_banner','-encoders'],{encoding:'utf8'});
    if(check.status!==0||!check.stdout.includes('libvpx-vp9'))return t.skip('requires a local VP9 encoder');
    const frames=[];
    for(let i=-5;i<35;i++){
      const gray=Buffer.alloc(128*96,i<0?50+i*2:208);
      if(i%2)for(let y=8;y<24;y++)gray.fill(32,y*128+8,y*128+24);
      if(i===7)for(let y=72;y<88;y++)gray.fill(64,y*128+96,y*128+112);
      frames.push(gray);
    }
    const result=spawnSync('ffmpeg',['-hide_banner','-loglevel','error','-f','rawvideo','-pixel_format','gray',
      '-video_size','128x96','-framerate','10','-i','pipe:0','-an','-c:v','libvpx-vp9','-threads','1',
      '-pix_fmt','yuv420p','-lossless','1','-g','1','-f','webm','pipe:1'],{input:Buffer.concat(frames)});
    assert.equal(result.status,0,result.stderr.toString());
    const page=await viewer(t);
    const input=async buffer=>{
      await page.setInputFiles('#clip',{name:'sample.webm',mimeType:'video/webm',buffer});
      await page.waitForFunction(()=>!document.getElementById('actions').disabled,null,{timeout:12000});
    };
    await page.fill('#start','0.5');
    await input(result.stdout);
    assert.equal(await page.isVisible('#report'),true,await page.innerText('#error'));
    assert.equal(await page.locator('#timeline button').count(),30);
    assert.match(await page.innerText('#title'),/第 8 帧/);
    await page.click('#timeline .alert');
    await page.waitForFunction(()=>document.querySelector('#frame').textContent.includes('1.20 s'),null,{timeout:3500});
    assert.ok(await page.isVisible('#video-note'));
    await page.click('#clear');
    assert.equal(await page.isVisible('#report'),false);
    assert.equal(await page.isVisible('#video-note'),false);
    await page.fill('#start','0');
    await input(Buffer.from('empty'));
    assert.match(await page.innerText('#error'),/录像/);
  });
