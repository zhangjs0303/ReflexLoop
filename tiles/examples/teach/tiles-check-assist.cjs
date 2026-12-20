'use strict';
// An explicit, non-benchmark integration check. Input is the old synthetic
// A opening. No user data or memory file, no retry and no headful browser.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const assert=require('node:assert/strict');
const {PNG}=require('pngjs');
const {openStudio}=require('./tiles-studio.cjs');
const {checkModel,decideOne}=require('./tiles-model.cjs');
const {hash,message}=require('../visual-transfer/harness.cjs');
const {find,extract,frame}=require('../visual-transfer/vision.cjs');
const {createMemory}=require('../../src/tile-memory.cjs');

function inspect(html,receipt){
  const data=html.match(/<script id="journal" type="application\/json">([^<]+)<\/script>/);
  assert(data);
  const {entries,images}=JSON.parse(data[1]);
  const image=id=>Buffer.from(images[id],'base64');
  assert(entries.length>=1&&entries.length<=10);
  assert.equal(entries[0].source,'model');
  assert.equal(entries[0].known,0);
  assert.equal(entries[0].trace.checked,0);
  assert.equal(entries[0].trace.hit,null);
  const mem=createMemory();
  let ok=0,local=0;
  if(receipt){
    const picture=PNG.sync.read(image(entries[0].before));
    const png=PNG.sync.write(picture,{colorType:2,inputColorType:6});
    assert.equal(receipt.imageSha,hash(png));
    assert.equal(receipt.promptSha,hash(message([])));
    assert.equal(receipt.tool,'read_image');assert(receipt.imageRead);
    assert.deepEqual(entries[0].action,receipt.action);
  }else assert.equal(entries[0].status,'unavailable');
  for(const [i,step] of entries.entries()){
    assert.equal(step.trace.mode,'assist');
    assert.equal(step.board,'A');assert.equal(step.round,1);
    const skills=mem.patterns(),before=frame(image(step.before));
    assert.equal(step.known,skills.length);
    if(i){
      assert.equal(step.source,'local');
      assert.equal(entries[i-1].status,'ok');
      assert.equal(step.before,entries[i-1].after);
      const pos=skills.findIndex(p=>find(before,[p]));
      if(pos<0){
        assert.equal(step.status,'miss');assert.equal(step.action,null);
        assert.equal(step.trace.hit,null);assert.equal(step.trace.checked,skills.length);
      }else{
        assert.equal(step.trace.hit,pos+1);assert.equal(step.trace.checked,pos+1);
        assert.deepEqual(step.action,find(before,skills).action);
      }
      assert.equal(step.added,0);
    }
    if(step.status!=='ok'){assert.equal(i,entries.length-1);break}
    const first=frame(image(step.first),before.geometry);
    assert.equal(first.lamp,0xd6ff3e);
    assert.equal(frame(image(step.after)).lamp,0x44eecc);
    if(!i)assert.equal(mem.learn(extract(before,first,step.action)),step.added);
    else local++;
    ok++;
  }
  return {ok,local,attempts:entries.length,known:mem.patterns().length,last:entries.at(-1).status};
}

async function main(){
  assert(process.argv.length===4&&process.argv[2]==='--one-live-request');
  const out=path.resolve(process.argv[3]);
  const model=await checkModel();
  fs.mkdirSync(out,{mode:0o700});
  const temp=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'assist-check-'));
  let receipt=null,calls=0,app;
  const save=(name,bytes)=>fs.writeFileSync(path.join(out,name),bytes,{flag:'wx',mode:0o600});
  try{
    app=await openStudio({headless:true,seed:()=>1101,file:path.join(temp,'unused.json'),replayHome:temp,
      decideOne:async(png,patterns,signal)=>{
        assert.equal(++calls,1);assert.deepEqual(patterns,[]);
        return decideOne(png,patterns,signal,r=>{
          receipt=r;
          save('model.json',JSON.stringify(r,null,2)+'\n');
        });
      }});
    const p=app.page;
    p.setDefaultTimeout(8000);
    assert.equal(await p.textContent('#count'),'0');
    assert.equal(await p.textContent('#asked'),'0');
    await p.click('#assist');await p.click('#yes');
    await p.waitForFunction(()=>!document.querySelector('#export').disabled&&
      !document.querySelector('#model').disabled,null,{timeout:200000});
    await p.screenshot({path:path.join(out,'result.png'),fullPage:true});
    await p.click('#export');await p.click('#yes');
    await p.waitForFunction(()=>document.querySelector('#replay-status').textContent.includes('已导出前'));
    const folder=path.join(temp,'ReflexLoop-Replays'),names=fs.readdirSync(folder);
    assert.equal(names.length,1);
    const html=fs.readFileSync(path.join(folder,names[0]),'utf8');
    save('replay.html',html);
    assert.equal(calls,1);assert.equal(await p.textContent('#asked'),'1');
    const result=inspect(html,receipt);
    assert.equal(String(result.ok),await p.textContent('#ok'));
    assert.equal(String(result.local),await p.textContent('#local'));
    const summary={scope:'A opening, product integration only',...model,calls,verifiedImage:!!receipt,
      ...result,replaySha:hash(html)};
    save('result.json',JSON.stringify(summary,null,2)+'\n');
    console.log(JSON.stringify(summary));
    if(!receipt||result.local===0)process.exitCode=1;
  }finally{
    await app?.close();fs.rmSync(temp,{recursive:true,force:true});
  }
}
if(require.main===module)main().catch(()=>{
  console.error('带练接入核验未完成，已停止。未自动重试。');process.exitCode=1;
});
module.exports={inspect};
