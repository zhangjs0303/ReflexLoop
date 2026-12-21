'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {pathToFileURL}=require('node:url');
const {review,compare}=require('../compare.cjs');

test('an exact texture alone never passes the separate text review',()=>{
  const before={x:8,y:12,width:50,height:25},after={...before,y:50};
  const predictions=[{index:0,before,after,status:'moved'}];
  const first={lines:[{...before,text:'AB',confidence:1}]};
  const line={text:'AB',confidence:.95,x:12,y:55,width:36,height:17};
  const check=lines=>review(first,predictions,{lines});
  assert.equal(check([line]).result[0].confirmed,true);
  for(const lines of [[],[{...line,text:'ABC'}],[{...line,x:7}],[{...line,y:51,height:25}],
    [{...line,confidence:.89}],[line,{...line,text:'ＡＢ',y:100}],[line,{...line,text:'new'}]]){
    const result=check(lines);
    assert.equal(result.result[0].confirmed,false);
    assert.equal(result.independent.length,lines.length);
  }
  const unmatched=review(first,[{index:0,before,after:null,status:'missing'}],{lines:[line]});
  assert.deepEqual(unmatched.independent,[0]);
  assert.equal(unmatched.result[0].confirmed,false);
});

let chromium;
try{({chromium}=require('playwright'));}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}
test('offline CLI checks two local PNGs, rejects overwrite, and displays only local layers',
  {skip:!chromium||process.platform!=='darwin',timeout:90000},async t=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rl-diff-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const sample=path.join(dir,'report.html'),out=path.join(dir,'private.html');
    const counts=await compare('--demo',null,sample);
    assert.equal(counts.first,4);
    assert.equal(counts.second,4);
    assert.ok(counts.moved>=1);
    assert.ok(counts.unpaired>=1);
    const body=fs.readFileSync(sample,'utf8');
    const pics=[...body.matchAll(/data:image\/png;base64,([A-Za-z0-9+/=]+)/g)];
    assert.equal(pics.length,2);
    const files=pics.map((m,i)=>{
      const file=path.join(dir,'private-source-'+i+'.png');
      fs.writeFileSync(file,Buffer.from(m[1],'base64'));
      return file;
    });
    const launcher=path.join(__dirname,'..','compare.command');
    const summary=JSON.parse(execFileSync(launcher,[...files,out],{encoding:'utf8',timeout:45000}));
    assert.deepEqual(summary,counts);
    assert.equal(fs.statSync(out).mode&0o777,0o600);
    const pageHTML=fs.readFileSync(out,'utf8');
    assert.doesNotMatch(pageHTML,/private-source|<script|合成界面/);
    assert.ok(!pageHTML.includes(dir));
    await assert.rejects(compare(...files,out));
    assert.equal(fs.readFileSync(out,'utf8'),pageHTML);
    const browser=await chromium.launch({headless:true,args:['--disable-gpu','--disable-background-networking']});
    t.after(()=>browser.close());
    const page=await browser.newPage({offline:true,serviceWorkers:'block',javaScriptEnabled:false});
    const url=pathToFileURL(out).href,requests=[];
    page.on('request',r=>{if(r.url()!==url&&!r.url().startsWith('data:'))requests.push(r.resourceType());});
    await page.goto(url);
    for(const width of [320,768,1280]){
      await page.setViewportSize({width,height:900});
      for(const [mode,n] of [['original',0],['matching',counts.first+counts.moved+counts.fixed+counts.unconfirmed],
        ['verification',counts.first+counts.second]]){
        await page.locator('#'+mode+' + span').click();
        assert.equal(await page.locator('.box:visible').count(),n);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      }
      assert.ok(await page.locator('.count strong').evaluate(b=>b.getBoundingClientRect().height<=
        parseFloat(getComputedStyle(b).lineHeight)+1));
    }
    assert.deepEqual(requests,[]);
  });
