'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {rgbPlane,encodePlane}=require('../sdk.cjs');
const {createPixelLabels,readPixelColumn}=require('../pixel-labels.cjs');
const {locate}=require('../marked-map.cjs');
const {image}=require('./transfer-fixture.cjs');
const lines=['BASS','LEAD','TONE','WAVE'].map((text,i)=>({text,confidence:1,x:139,y:122+i*108,width:128,height:40}));
function scan(rows=lines){return {width:900,height:570,lines:rows};}
test('only the OCR copy loses the repeated marks, and the recognizer gets no target',async()=>{
  const png=image(0),original=Buffer.from(png);
  const recognize=createPixelLabels({recognize:async(masked,options)=>{
    assert.deepEqual(Object.keys(options),['signal']);
    assert.ok(!png.equals(masked));
    const a=rgbPlane(masked),b=rgbPlane(png);
    for(let i=0;i<4;i++){
      const m=3*(900*(142+108*i)+90);
      assert.notDeepEqual(a.pixels.subarray(m,m+3),b.pixels.subarray(m,m+3));
    }
    return scan();
  }});
  const result=await locate({shot:{clean:png},text:'TONE',recognize,guard(){}});
  assert.equal(result.target.x,64);assert.equal(result.target.y,332);
  assert.deepEqual(png,original);
});
for(const [name,edit] of [
  ['weak',ls=>ls[1].confidence=.7],
  ['duplicate',ls=>ls[0].text='LEAD'],
  ['missing',ls=>ls.pop()],
  ['occluded',ls=>ls[0].x=75],
  ['nearby competing text',ls=>ls.push({...ls[2],x:121,width:12,text:'x'})],
  ['outside the raster',ls=>ls[2].x=-1],
])test('reject '+name+' labels',async()=>{
  const ls=structuredClone(lines);edit(ls);
  await assert.rejects(readPixelColumn(image(0),async()=>scan(ls)));
});
test('two plausible columns do not trigger OCR or a guess',async()=>{
  const a=rgbPlane(image(0));
  for(let y=100;y<502;y++){
    const i=3*(a.width*y+64);
    a.pixels.copy(a.pixels,3*(a.width*y+710),i,i+52*3);
  }
  let called=0;
  await assert.rejects(readPixelColumn(encodePlane(a).png,async()=>{called++;return scan();}),/unknown-pixel-column/);
  assert.equal(called,0);
});
test('abort and mutable OCR results cannot be used',async()=>{
  const ac=new AbortController();
  const r=createPixelLabels({recognize:()=>{ac.abort();return scan();}});
  await assert.rejects(r(image(0),{signal:ac.signal}),{name:'AbortError'});
  const mutate=createPixelLabels({recognize:png=>{png[33]^=1;return scan();}});
  await assert.rejects(mutate(image(0)),/switch-frame-changed/);
});
let available=process.platform==='darwin';
try{require.resolve('playwright');}catch{available=false;}
test('offline practice window uses Vision for labels, blocks an overlay and resumes on a new goal',
 {skip:!available,timeout:65000},async t=>{
   const app=await require('../playground.cjs').launch({headless:true,pixels:true});
   t.after(()=>app.close());
   const page=app.page,errors=[];
   page.on('pageerror',e=>errors.push(e.message));
   assert.match(await page.locator('#limits').textContent(),/OCR/);
   for(let i=0;i<11;i++){
     await page.locator('#next').click();
     await page.waitForSelector('#reset:enabled');
     assert.equal(await page.locator('#log li').count(),i+1);
     assert.equal(await page.locator('#reads').textContent(),(i<3?2:0)+' / '+([0,3,5].includes(i)?1:0));
     assert.equal(await page.locator('#taps').textContent(),[4,7].includes(i)?'0':'1');
     if(i===7)assert.match(await page.locator('#phase').textContent(),/SUSPENDED/);
     if(i===8)assert.match(await page.locator('#detail').textContent(),/Mint/);
   }
   assert.deepEqual(errors,[]);
});
