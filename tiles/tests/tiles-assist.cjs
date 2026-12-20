'use strict';
// UI boundary checks only. This adapter never supplies a move or starts DSH.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const {openStudio}=require('../examples/teach/tiles-studio.cjs');
const {inspect}=require('../examples/teach/tiles-check-assist.cjs');
const {load,check}=require('../examples/teach/tiles-audit-assist.cjs');
const {createHash}=require('node:crypto');

test('independent reconstruction checks the exact synthetic example and rejects edited rows',()=>{
  const source=load();
  const result=check(source);
  assert.equal(result.verifiedFrames,21);
  assert.deepEqual(result.used,[1,1,1,1,1,1,1,1,1]);
  assert.deepEqual([result.blocks,result.primary],[56,31]);
  assert.deepEqual(inspect(source.html,source.model),{ok:10,local:9,attempts:10,known:1,last:'ok'});
  assert.throws(()=>check({...source,model:{...source.model,imageSha:'0'.repeat(64)}}),/first model image/);
  assert.throws(()=>check({...source,model:{...source.model,action:[1,1,1,2]}}),/model action/);
  for(const change of [
    data=>{data.entries[1].cleared++},
    data=>{data.entries[1].trace.hit=2},
    data=>{data.entries[1].action.reverse()},
    data=>{data.entries[1].before=data.entries[0].before},
    data=>{data.entries[1].after=data.entries[0].after},
    data=>{data.entries[1].source='model'}
  ]){
    const html=source.html.replace(/(<script id="journal" type="application\/json">)([^<]+)(<\/script>)/,
      (_,open,body,close)=>{const data=JSON.parse(body);change(data);return open+JSON.stringify(data)+close});
    assert.notEqual(html===source.html,true);
    const summary={...source.summary,replaySha:createHash('sha256').update(html).digest('hex')};
    assert.throws(()=>check({...source,html,summary}));
  }
});

test('assist needs a trusted owner, explains its budget, lets Esc cancel and saves the refusal', {timeout:30000},async t=>{
  const home=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'assist-offline-'));
  t.after(()=>fs.rmSync(home,{force:true,recursive:true}));
  let calls=0;
  const app=await openStudio({file:path.join(home,'unused'),replayHome:home,
    seed:b=>({A:1101,B:1201})[b],
    decideOne:(png,bank,signal)=>{
      calls++;
      if(calls>1)throw Error('offline');
      return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error()),{once:true}));
    }});
  t.after(()=>app.close());
  const p=app.page,errors=[];
  p.on('pageerror',()=>errors.push('page'));
  p.on('request',r=>{if(!r.url().startsWith('data:'))errors.push('network')});
  const click=id=>p.click('#'+id),confirm=async id=>{await click(id);await click('yes')};
  p.setDefaultTimeout(8000);
  assert(!await p.isDisabled('#assist'));
  for(const width of [320,390,800,1280]){
    await p.setViewportSize({width,height:820});
    assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  }
  await p.click('[data-board=B]');
  await p.waitForFunction(()=>document.querySelector('#tag').textContent.startsWith('B')&&!document.querySelector('#model').disabled);
  assert(await p.isDisabled('#assist'));
  await p.click('[data-board=A]');
  await p.waitForFunction(()=>!document.querySelector('#assist').disabled);
  const before=await p.getAttribute('#screen','src');
  await p.evaluate(()=>document.querySelector('#assist').click());
  assert(!await p.isVisible('dialog'));
  await click('assist');assert.match(await p.textContent('#detail'),/最多请求一次/);
  await p.evaluate(()=>document.querySelector('#yes').click());
  assert(await p.isVisible('dialog'));await click('back');
  assert.equal(calls,0);assert.deepEqual(fs.readdirSync(home),[]);
  await confirm('assist');
  await p.waitForFunction(()=>document.querySelector('#asked').textContent==='1');
  assert(await p.isDisabled('#assist'));assert(await p.isDisabled('#export'));
  await p.keyboard.press('Escape');
  await p.waitForFunction(()=>!document.querySelector('#assist').disabled);
  assert.equal(await p.textContent('#title'),'已经停下');
  assert.equal(await p.getAttribute('#screen','src'),before);
  assert.equal(calls,1);assert.equal(await p.textContent('#ok'),'0');
  await confirm('discard');await p.waitForFunction(()=>document.querySelector('#export').disabled&&!document.querySelector('#assist').disabled);
  await confirm('assist');
  await p.waitForFunction(()=>document.querySelector('#title').textContent==='这次没能接管');
  assert.equal(calls,2);assert.equal(await p.textContent('#count'),'0');
  assert.match(await p.textContent('#batch'),/模型 1 次/);
  await confirm('export');
  await p.waitForFunction(()=>document.querySelector('#replay-status').textContent.includes('已导出前'));
  const dir=path.join(home,'ReflexLoop-Replays'),file=path.join(dir,fs.readdirSync(dir)[0]);
  const html=fs.readFileSync(file,'utf8');
  assert.match(html,/"status":"unavailable"/);
  assert.match(html,/"mode":"assist"/);
  assert(!html.includes(home));
  assert.throws(()=>inspect(html,null)); // verifier requires an initial A opening, not a later round
  assert.deepEqual(errors,[]);
});
