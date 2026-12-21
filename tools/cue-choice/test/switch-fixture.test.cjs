'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {openSwitches}=require('./switch-fixture.cjs');
const {createMacOCRWorker}=require('../macos/ocr-worker.cjs');
const {rgbPlane}=require('../sdk.cjs');
let chromium;
try{({chromium}=require('playwright'));}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}
const names=['音乐设置','音效设置','画面设置','语言设置'];
const capture=page=>page.screenshot({type:'png',scale:'css'});
const click=(page,r)=>page.mouse.click(r.x+r.width/2,r.y+r.height/2);
const create=(order,bits)=>order.map((n,i)=>({text:names[n],on:bits[i]==='1'}));
function patch({width,pixels},r){
  const out=[];
  for(let y=r.y-12;y<r.y+r.height+12;y++){
    const left=3*(width*y+r.x-12);
    out.push(pixels.subarray(left,left+3*(r.width+24)));
  }
  return Buffer.concat(out);
}

test('the offline Canvas exposes only pixels and only a trusted track click changes the exact visual state',
  {skip:!chromium,timeout:30000},async t=>{
    const {page,close,layout,read,epoch,events}=await openSwitches();
    t.after(close);
    const initial=await read(),start=await epoch();
    assert.deepEqual(initial.map(({text,on})=>({text,on})),create([0,1,2],'000'));
    assert.equal(start,1);
    assert.deepEqual(await page.evaluate(()=>[document.body.innerText,
      ...[...document.body.children].map(e=>e.tagName)]),['','CANVAS']);
    const a=await capture(page),before=rgbPlane(a);
    assert.deepEqual([before.width,before.height],[820,540]);
    const source=patch(before,initial[0]);
    for(const r of initial)assert.deepEqual(patch(before,r),source);
    await page.mouse.click(94,110);
    await page.mouse.click(initial[0].x,initial[0].y);
    await page.dispatchEvent('canvas','click',{clientX:685,clientY:110});
    await page.mouse.move(685,110);
    assert.equal(await epoch(),start);
    assert.deepEqual(await events(),[]);
    assert.ok((await capture(page)).equals(a));
    await click(page,initial[0]);
    const b=rgbPlane(await capture(page));
    assert.equal(await epoch(),start+1);
    assert.deepEqual(await events(),[{x:685,y:110,text:names[0],trusted:true}]);
    assert.deepEqual((await read()).map(r=>r.on),[true,false,false]);
    const changed=patch(b,initial[0]);
    assert.ok(!source.equals(changed));
    const {x,y,width,height}=initial[0];
    for(let j=y;j<y+height;j++){
      const i=(j*b.width+x)*3;
      before.pixels.copy(b.pixels,i,i,i+width*3);
    }
    assert.ok(b.pixels.equals(before.pixels));
    await click(page,initial[0]);
    assert.equal(await epoch(),start+2);
    assert.ok((await capture(page)).equals(a));
    const reordered=create([3,2,0,1],'1001');
    await layout(reordered);
    assert.equal(await epoch(),start+3);
    const moved=await read(),after=rgbPlane(await capture(page));
    assert.deepEqual(moved.map(({text,on})=>({text,on})),reordered);
    for(const r of moved)assert.ok(patch(after,r).equals(r.on?changed:source));
    await assert.rejects(layout(reordered.slice(0,2)),/invalid-switch-layout/);
    await assert.rejects(layout([...reordered.slice(0,2),{text:'',on:true}]),/invalid-switch-row/);
    assert.deepEqual(await read(),moved);
    assert.equal(await epoch(),start+3);
    assert.equal((await events()).length,2);
  });

test('local Vision reads the full Canvas before and after real clicks, including moved labels and a novel fourth row',
  {skip:process.platform!=='darwin'||!chromium,timeout:90000},async t=>{
    const {page,read,close,layout,events}=await openSwitches();
    t.after(close);
    const worker=createMacOCRWorker();
    t.after(()=>worker.close());
    async function inspect(){
      const png=await capture(page);
      const scan=await worker(png);
      const expected=await read();
      assert.deepEqual([scan.width,scan.height],[820,540]);
      const lines=scan.lines.sort((a,b)=>a.y-b.y);
      assert.deepEqual(lines.map(l=>l.text),expected.map(r=>r.text));
      for(const [i,l] of lines.entries()){
        assert.ok(l.confidence>=.9,JSON.stringify(l));
        const r=expected[i];
        assert.ok(l.x+l.width+24<r.x);
        assert.ok(Math.abs(l.y+l.height/2-r.y-r.height/2)<8);
      }
      return expected;
    }
    const initial=await inspect();
    await click(page,initial[0]);
    await inspect();
    await layout(create([2,0,1],'010'));
    const moved=await inspect();
    await click(page,moved[1]);
    await inspect();
    await layout(create([3,2,0,1],'0011'));
    const four=await inspect();
    await click(page,four[0]);
    await inspect();
    assert.equal(worker.stats().completed,6);
    assert.deepEqual((await events()).map(e=>[e.text,e.trusted]),[
      [names[0],true],[names[0],true],[names[3],true]]);
  });
