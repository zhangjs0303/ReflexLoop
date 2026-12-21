'use strict';
const {describe,test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync,spawnSync}=require('node:child_process');
const {mkdtempSync,rmSync,writeFileSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {createMacOCRWorker}=require('../ocr-worker.cjs');

describe('persistent Vision reader',{skip:process.platform!=='darwin'},()=>{
  let dir,binary,fixture;
  before(()=>{
    dir=mkdtempSync(join(tmpdir(),'reflex-ocr-worker-'));
    binary=join(dir,'worker');
    execFileSync('/usr/bin/xcrun',['swiftc','-module-cache-path',join(dir,'modules'),
      join(__dirname,'..','local-ocr.swift'),'-o',binary],
      {env:{...process.env,TMPDIR:dir},timeout:120000});
    fixture=join(dir,'fixture');
    // A protocol-only stub for deterministic I/O faults. It never sees
    // real screenshots or runs in the OCR integration test.
    writeFileSync(fixture,`#!/usr/bin/env node
      if(process.argv[2]!=='--worker')process.exit(1);
      let data=Buffer.alloc(0),previous;
      process.stdin.on('data',part=>{
        data=Buffer.concat([data,part]);
        if(data.length<8||data.length<data.readUInt32BE(4)+8)return;
        const job=data; data=Buffer.alloc(0);
        const head=Buffer.from(job.subarray(0,8)),flag=job[40];
        const id=head.readUInt32BE();
        const body=Buffer.from(JSON.stringify({width:flag===6?2:1,height:1,lines:[]}));
        if(flag===1)return;
        if(flag===2)head.writeUInt32BE(previous??0);
        previous=id;
        head.writeUInt32BE(flag===3?1048577:body.length,4);
        if(flag===4){process.stdout.end(head);return;}
        if(flag===5){process.stdout.write(Buffer.concat([head,body,body]));return;}
        process.stdout.write(head.subarray(0,3));
        setTimeout(()=>process.stdout.write(Buffer.concat([head.subarray(3),body.subarray(0,1)])),5);
        setTimeout(()=>process.stdout.write(body.subarray(1)),10);
      });`,{mode:0o700});
  });
  after(()=>{if(dir)rmSync(dir,{recursive:true,force:true});});
  function fake(flag=0){
    const png=Buffer.alloc(33);
    png.write('89504e470d0a1a0a0000000d49484452',0,'hex');
    png.writeUInt32BE(1,16); png.writeUInt32BE(1,20); png[32]=flag;
    return png;
  }
  function reader(t,settings={}){
    const recognize=createMacOCRWorker({executable:fixture,timeoutMs:3000,...settings});
    t.after(()=>recognize.close());
    return recognize;
  }
  test('one compiled worker reads changing real images in sequence and restarts after a corrupt PNG',async t=>{
    const {chromium}=require('playwright');
    const browser=await chromium.launch({headless:true});
    t.after(()=>browser.close());
    const page=await browser.newPage({offline:true,serviceWorkers:'block',viewport:{width:640,height:220}});
    const recognize=reader(t,{executable:binary,timeoutMs:30000});
    async function scan(text){
      await page.setContent('<div style="margin:40px;font:bold 64px Arial">'+text+'</div>');
      const png=await page.screenshot({type:'png'});
      const reading=recognize(png);
      png.fill(0); // A mutable host buffer cannot replace a queued frame.
      const frame=await reading;
      assert.equal(frame.width,640);
      assert.equal(frame.height,220);
      assert.deepEqual(frame.lines.map(l=>l.text),[text]);
    }
    await scan('ORANGE');await scan('GREEN');await scan('ORANGE');
    assert.deepEqual(recognize.stats(),{starts:1,completed:3,busy:false,closed:false});
    await assert.rejects(recognize(fake()),{code:'ocr-unavailable'});
    await scan('GREEN');
    assert.equal(recognize.stats().starts,2);
  });
  test('Swift framing rejects oversized and incomplete packets before recognition',()=>{
    for(const [length,count,code] of [[8388609,8,'image_too_large'],[32,8,'invalid_png'],
      [33,7,'invalid_png'],[4096,12,'invalid_png']]){
      const bytes=Buffer.alloc(12);bytes.writeUInt32BE(length,4);
      const out=spawnSync(binary,['--worker'],{input:bytes.subarray(0,count),timeout:10000,encoding:'utf8'});
      assert.ifError(out.error);assert.equal(out.status,1);
      assert.equal(out.stdout,'');assert.equal(out.stderr.trim(),code);
    }
  });
  test('lazy startup, unsupported settings and early abort leave no child',async t=>{
    assert.throws(()=>createMacOCRWorker({executable:'relative'}),{code:'bad-ocr-settings'});
    assert.throws(()=>createMacOCRWorker({timeoutMs:0}),{code:'bad-ocr-settings'});
    const recognize=reader(t);
    await assert.rejects(recognize(Buffer.alloc(5)),{code:'bad-png'});
    await assert.rejects(recognize(Buffer.alloc(8388609)),{code:'bad-png'});
    await assert.rejects(recognize(fake(),{signal:AbortSignal.abort()}),{name:'AbortError'});
    assert.equal(recognize.stats().starts,0);
    const absent=reader(t,{executable:join(dir,'missing')});
    await assert.rejects(absent(fake()),{code:'ocr-unavailable'});
  });
  test('one outstanding request, cancellation and close isolate late output',async t=>{
    const recognize=reader(t);
    const controller=new AbortController();
    const reading=recognize(fake(1),{signal:controller.signal});
    await assert.rejects(recognize(fake()),{code:'ocr-busy'});
    controller.abort();
    await assert.rejects(reading,{name:'AbortError'});
    assert.deepEqual(await recognize(fake()),{width:1,height:1,lines:[]});
    assert.equal(recognize.stats().starts,2);
    const pending=assert.rejects(recognize(fake(1)),{code:'ocr-closed'});
    await Promise.all([pending,recognize.close(),recognize.close()]);
    await assert.rejects(recognize(fake()),{code:'ocr-closed'});
    assert.deepEqual(recognize.stats(),{starts:2,completed:1,busy:false,closed:true});
  });
  test('timeout is terminal for that process only',async t=>{
    const recognize=reader(t,{timeoutMs:750});
    await assert.rejects(recognize(fake(1)),{code:'ocr-timeout'});
    assert.equal((await recognize(fake())).width,1);
    assert.equal(recognize.stats().starts,2);
  });
  test('partial responses are reassembled, stale ids, excess bytes and mismatched sizes retire the channel',async t=>{
    const recognize=reader(t);
    for(const flag of [2,3,4,5,6]){
      assert.equal((await recognize(fake())).width,1);
      await assert.rejects(recognize(fake(flag)),{code:flag===4?'ocr-unavailable':'ocr-protocol'});
    }
    assert.equal(recognize.stats().starts,5);
    assert.equal(recognize.stats().completed,5);
  });
});
