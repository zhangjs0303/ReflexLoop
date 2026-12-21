'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {pathToFileURL}=require('node:url');
const {encodePlane}=require('../sdk.cjs');
const {render,inspect}=require('../inspect.cjs');
const width=160,height=120;
const sample=(solid=false)=>{
  const pixels=Buffer.alloc(width*height*3,255);
  for(const y of [10,70]){
    for(let j=y;j<y+40;j++)pixels.fill(215,3*(j*width+8),3*(j*width+152));
    for(let j=y+15;j<y+25;j++){
      pixels.fill(0,3*(j*width+64),3*(j*width+96));
      // Glyph interiors have both paper and ink. A solid patch cannot
      // support a transcription even when a reader reports a high score.
      if(!solid)pixels.fill(215,3*(j*width+78),3*(j*width+82));
    }
  }
  return encodePlane({width,height,pixels}).png;
};
const line=(text,y,confidence=1)=>({text,x:64,y,width:32,height:10,confidence});
test('read-only report checks all boxes and keeps uncertain observations visible',async()=>{
  const png=sample();
  const flat=await render(sample(true),{width,height,lines:[line('BLUE',25),line('GREEN',85)]});
  assert.equal(flat.summary.matched,false);
  for(const [lines,matched] of [
    [[line('BLUE',25),line('GREEN',85)],true],
    [[line('BLUE',25),line('GREEN',85,.5)],false],
    [[line('BLUE',25),line('BLUE',85)],false],
    [[line('BLUE',25)],false],
    [[line('BLUE',25),line('missing',50),line('GREEN',85)],false]
  ]){
    const result=await render(png,{width,height,lines});
    assert.equal(result.summary.rectangles,2);
    assert.equal(result.summary.matched,matched);
    assert.ok(result.html.includes('BLUE'));
    if(result.summary.low)assert.match(result.html,/0\.500/);
  }
});
test('direct report rendering removes PNG comments without changing the pixels',async()=>{
  const png=sample(),body=Buffer.from('tEXtComment\0private note','latin1');
  const chunk=Buffer.alloc(8+body.length);
  chunk.writeUInt32BE(body.length-4,0);
  body.copy(chunk,4);
  chunk.writeUInt32BE(0x944a5009,chunk.length-4); // CRC32 of the type and payload
  const annotated=Buffer.concat([png.subarray(0,33),chunk,png.subarray(33)]);
  const {html}=await render(annotated,{width,height,lines:[]});
  const image=html.match(/data:image\/png;base64,([A-Za-z0-9+/=]+)/)[1];
  assert.deepEqual(Buffer.from(image,'base64'),png);
});
test('text from an input image cannot become markup, a path or a network resource',async()=>{
  const evil='</bdi><script>alert(1)</script><img src="https://example.invalid"><bdi>';
  const {html}=await render(sample(),{width,height,lines:[line(evil,25)]});
  assert.ok(!html.includes('<script')&&!html.includes('src="https:'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.equal((html.match(/<img /g)||[]).length,1);
  assert.match(html,/default-src 'none'/);
  await assert.rejects(render(sample(),{width,height,lines:[{...line('A',25),x:NaN}]}));
});
let chromium;
try{({chromium}=require('playwright'));}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}
test('a local screenshot works without a GUI, synthetic input stays private and the output cannot overwrite a file',
  {skip:process.platform!=='darwin'||!chromium,timeout:90000},async t=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rl-check-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const png=path.join(dir,'private source.png'),first=path.join(dir,'sample.html'),out=path.join(dir,'checked.html');
    const result=await inspect('--chinese',first);
    assert.equal(result.rectangles,2);
    const image=fs.readFileSync(first,'utf8').match(/data:image\/png;base64,([A-Za-z0-9+/=]+)/)[1];
    fs.writeFileSync(png,Buffer.from(image,'base64'),{mode:0o600});
    const launcher=path.join(__dirname,'..','inspect.command');
    const meta=JSON.parse(execFileSync('/bin/zsh',['-f',launcher,png,out],{encoding:'utf8',timeout:40000}));
    assert.deepEqual(meta,result);
    assert.ok(meta.lines>=1);
    const pageSource=fs.readFileSync(out,'utf8');
    assert.ok(!pageSource.includes('private source')&&!pageSource.includes(dir));
    assert.ok(!pageSource.includes('合成示例'));
    assert.equal(fs.statSync(out).mode&0o777,0o600);
    await assert.rejects(inspect(png,out));
    assert.equal(fs.readFileSync(out,'utf8'),pageSource);
    const browser=await chromium.launch({headless:true,args:['--disable-gpu','--disable-background-networking']});
    t.after(()=>browser.close());
    const page=await browser.newPage({offline:true,javaScriptEnabled:false,serviceWorkers:'block'});
    const url=pathToFileURL(out).href,unexpected=[];
    page.on('request',r=>{if(r.url()!==url&&!r.url().startsWith('data:'))unexpected.push(r.resourceType());});
    await page.goto(url);
    for(const w of [320,1280]){
      await page.setViewportSize({width:w,height:750});
      for(const [mode,n] of [['raw',0],['shape',2],['ink',meta.lines]]){
        await page.locator('#'+mode+' + span').click();
        assert.equal(await page.locator('.box:visible').count(),n);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      }
    }
    assert.deepEqual(unexpected,[]);
  });
