'use strict';
// Replay the existing UI fixtures only. No model, desktop or personal files.
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {pathToFileURL}=require('node:url');
const {openStudio}=require('../examples/teach/tiles-studio.cjs');
const {PNG}=require('pngjs');
const seed=b=>({A:1101,B:1201,C:1301})[b];

test('trusted export across boards, cancel, retry, discard and reopen in an isolated browser', {timeout:45000},async t=>{
  const home=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'studio-export-'));
  t.after(()=>fs.rmSync(home,{force:true,recursive:true}));
  const folder=path.join(home,'ReflexLoop-Replays');
  let asks=0;
  const app=await openStudio({seed,file:path.join(home,'memory.json'),replayHome:home,
    decideOne:(png,items,signal)=>{
      asks++;
      return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error()),{once:true}));
    }});
  t.after(()=>app.close());
  const p=app.page,faults=[];
  p.setDefaultTimeout(9500);
  p.on('pageerror',()=>faults.push('studio'));
  const click=k=>p.click('#'+k);
  const confirm=async k=>{await click(k);await click('yes')};
  const wait=async n=>p.waitForFunction(n=>!document.querySelector('#model').disabled&&
    document.querySelector('#replay-count').textContent===n+' / 60 条',n);
  const original=await p.getAttribute('#screen','src');
  await wait(0);assert(await p.isDisabled('#export'));
  await p.focus('#screen');await p.keyboard.type('b6c6');await wait(1);
  await p.evaluate(()=>document.querySelector('#export').click());
  assert(!await p.isVisible('dialog'));
  await click('export');await click('back');
  assert.deepEqual(fs.readdirSync(home),[]);
  await click('one');await wait(2);
  for(const board of ['B','C']){
    await p.click('[data-board='+board+']');
    await p.waitForFunction(b=>document.querySelector('#tag').textContent.startsWith(b)&&
      !document.getElementById('one').disabled,board);
    await click('one');await wait(board==='B'?3:4);
  }
  assert.equal(asks,0);assert.deepEqual(fs.readdirSync(home),[]);
  // A regular file at the destination must remain untouched.
  fs.writeFileSync(folder,'leave');
  await confirm('export');await wait(4);
  assert.match(await p.textContent('#replay-status'),/导出失败/);
  assert.equal(fs.readFileSync(folder,'utf8'),'leave');fs.unlinkSync(folder);
  await confirm('export');await wait(4);
  const [name]=fs.readdirSync(folder);
  assert((await p.textContent('#replay-status')).includes(name));
  const file=path.join(folder,name),html=fs.readFileSync(file,'utf8');
  assert(!html.includes(home)&&!html.includes('studioCommand')&&!html.includes('"seed":'));
  const raw=JSON.parse(html.match(/<script id="journal" type="application\/json">(.+?)<\/script>/s)[1]);
  assert.deepEqual(raw.entries.map(v=>[v.board,v.round,v.source,v.action,v.known,v.added]),[
    ['A',1,'manual',[2,6,3,6],0,1],['A',1,'local',[1,1,1,2],1,0],
    ['B',2,'local',[5,4,6,4],1,0],['C',3,'local',[6,6,6,5],1,0]]);
  const decode=data=>PNG.sync.read(Buffer.from(data,'base64')).data;
  assert(decode(raw.images[0]).equals(decode(original.split(',')[1])));
  for(const step of raw.entries){
    assert.equal(step.status,'ok');
    assert.equal(decode(raw.images[step.first]).readUIntBE(4*(1000*40+40),3),0xd6ff3e);
    assert.equal(decode(raw.images[step.after]).readUIntBE(4*(1000*40+40),3),0x44eecc);
  }
  await confirm('model');await p.waitForFunction(()=>document.querySelector('#asked').textContent==='1');
  await p.keyboard.press('Escape');await wait(5);
  assert.equal(asks,1);
  await confirm('export');await wait(5);
  const second=fs.readdirSync(folder).filter(n=>n!==name);
  assert.equal(second.length,1);
  assert.match(fs.readFileSync(path.join(folder,second[0]),'utf8'),/"status":"stopped"/);
  await click('discard');await click('back');await wait(5);
  await confirm('discard');await wait(0);
  assert.equal(await p.textContent('#count'),'1');
  assert.equal(fs.readFileSync(file,'utf8'),html);
  assert.deepEqual(fs.readdirSync(home),['ReflexLoop-Replays']);
  const ctx=await app.browser.newContext({offline:true,serviceWorkers:'block'});
  const viewer=await ctx.newPage(),url=pathToFileURL(file).href;
  viewer.setDefaultTimeout(4000);
  viewer.on('pageerror',()=>faults.push('replay'));
  viewer.on('request',r=>{if(r.url()!==url&&!r.url().startsWith('data:'))faults.push('network')});
  await viewer.goto(url);
  assert.equal(await viewer.textContent('#action'),'B6 → C6');
  await viewer.click('#first');await viewer.click('#after');await viewer.click('#next');
  assert.equal(await viewer.textContent('#action'),'A1 → A2');
  await viewer.locator('#history button').last().click();
  assert.equal(await viewer.textContent('#action'),'F6 → F5');
  assert.deepEqual(faults,[]);
  await ctx.close();
});
