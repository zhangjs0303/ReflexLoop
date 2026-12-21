'use strict';
// Real local Apple Vision and two generated images only. No desktop capture,
// network service, model agent or external website participates.
const {test}=require('node:test');
const assert=require('node:assert/strict');
let chromium;
try{({chromium}=require('playwright'));}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}

const width=640,height=344;
const rectangles=()=>[24,192].map(y=>({x:40,y,width:560,height:128}));
const expected=words=>rectangles().map((box,i)=>({...box,text:words[i]}));

async function pictures(t){
  const browser=await chromium.launch({headless:true,args:['--disable-gpu','--disable-background-networking']});
  t.after(()=>browser.close());
  const page=await browser.newPage({offline:true,serviceWorkers:'block',javaScriptEnabled:false,
    acceptDownloads:false,deviceScaleFactor:1,viewport:{width,height}});
  let requests=0;
  await page.route('**/*',route=>{requests++;return route.abort();});
  async function render(words){
    await page.setContent('<!doctype html><style>body{margin:0;background:white}'+
      'button{display:block;border:0;padding:0;margin:0;position:absolute;appearance:none;'+
      'background:#efefef;color:black;text-align:center;font:bold 64px/128px Arial,sans-serif}</style>'+
      rectangles().map(({x,y,width:w,height:h},i)=>
        '<button type="button" style="left:'+x+'px;top:'+y+'px;width:'+w+'px;height:'+h+'px">'+
        words[i]+'</button>').join(''));
    return page.screenshot({type:'png',scale:'css'});
  }
  const original=await render(['ORANGE','LEMON']);
  const reordered=await render(['LEMON','ORANGE']);
  assert.ok(!original.equals(reordered));
  assert.equal(requests,0);
  await page.close();
  return {original,reordered};
}

test('a local Mac target read caches only the same pixels and revision and preserves current authorization',
  {skip:process.platform!=='darwin'||!chromium,timeout:90000},async t=>{
    const {createMacTargets}=require('../mac.cjs');
    const {original,reordered}=await pictures(t);
    const frame=(version,png=original)=>({version,width,height,png:Buffer.from(png)});
    let grants=0,allowed=true;
    // Default startup must work without a prebuilt Swift executable.
    const read=createMacTargets({
      regions(){
        grants++;
        // This grant provides rectangles only. No text, order hints or OCR
        // observations are passed to the reader by the test application.
        return allowed?rectangles():[];
      }
    });
    t.after(()=>read.close());
    const counts=()=>[read.stats().starts,read.stats().completed];
    const initial=expected(['ORANGE','LEMON']),swapped=expected(['LEMON','ORANGE']);
    await assert.rejects(read(frame(0)));
    const first=await read(frame(1));
    assert.deepEqual(first,initial);
    assert.deepEqual(counts(),[1,1]);
    // No object identity shortcuts, nor a mutable result as the authority.
    Reflect.set(first[0],'text','modified by caller');
    assert.deepEqual(await read(frame(1)),initial);
    assert.deepEqual(counts(),[1,1]);
    assert.equal(read.stats().cacheHits,1);
    assert.equal(grants,2);
    await assert.rejects(read(frame(1)));
    assert.deepEqual(counts(),[1,1]);

    assert.deepEqual(await read(frame(2)),initial);
    assert.deepEqual(counts(),[1,2]);
    // A byte mismatch poisons the revision, even if the original returns.
    await assert.rejects(read(frame(2,reordered)));
    await assert.rejects(read(frame(2)));
    assert.deepEqual(counts(),[1,2]);
    assert.deepEqual(await read(frame(3,reordered)),swapped);
    assert.deepEqual(counts(),[1,3]);
    const granted=grants;
    allowed=false;
    await assert.rejects(read(frame(3,reordered)));
    assert.equal(grants,granted+1);
    assert.deepEqual(counts(),[1,3]);
    allowed=true;
    assert.deepEqual(await read(frame(4)),initial);
    assert.deepEqual(counts(),[1,4]);
    const final=counts();
    await assert.rejects(read(frame(4),{signal:AbortSignal.abort()}));
    await assert.rejects(read(frame(3,reordered)));
    let nextVersion=5;
    for(const patch of [{width:width-1},{height:0},{version:-1},{version:7.5},{png:original.subarray(0,18)}]){
      await assert.rejects(read({...frame(nextVersion++),...patch}));
    }
    assert.deepEqual(counts(),final);
    await read.close();
    await assert.rejects(read(frame(nextVersion,reordered)));
    assert.deepEqual(counts(),final);
  });
