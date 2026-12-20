'use strict';
// Exercise the new user control with the original A opening and a manual
// replay of the recorded first gesture. Never access a real account.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {openStudio}=require('../examples/teach/tiles-studio.cjs');
const {pathToFileURL}=require('node:url');
const practice=path.resolve(__dirname,'../examples/teach/assist-demo/replay.html');
function unpack(html){
  const {entries,images}=JSON.parse(html.match(/<script id="journal" type="application\/json">([^<]+)<\/script>/)[1]);
  return {rows:entries,frame:index=>images[index]};
}
const center=(r,c)=>[236+(c-1)*88,184+(r-1)*88];
const equal=(a,b)=>a.every((v,i)=>v===b[i]);
const squared=(a,b)=>a.reduce((acc,x,i)=>acc+(x-b[i])**2,0);
function validate(html){
  const {rows,frame}=unpack(html),reference=unpack(fs.readFileSync(practice,'utf8'));
  assert.equal(rows[0].source,'manual');
  assert.equal(rows.length,11);
  assert(!rows[0].motion&&!rows.at(-1).motion);
  const total={closer:0,farther:0,equal:0,still:0};
  let gain=0,sum=[0,0],prior=null;
  for(const [j,row] of rows.entries()){
    assert.equal(row.status,'ok');
    if(j<reference.rows.length){
      const oracle=reference.rows[j];
      assert.deepEqual(row.action,oracle.action);
      for(const key of ['before','first','after']){
        assert(frame(row[key])===reference.frame(oracle[key]),'movement changed visible game state');
      }
    }
    if(!j)continue;
    assert.equal(row.source,'local');
    const target=center(...row.action);
    if(prior){
      assert.deepEqual(prior.actual,target);
      const d=prior.guess.map((x,i)=>x-prior.from[i]),norm=d[0]*d[0]+d[1]*d[1];
      if(norm){
        const r=d.reduce((a,x,i)=>a+x*(target[i]-prior.from[i]),0)/norm;
        gain=Math.min(1,Math.max(0,(gain+r)/2));
      }
      const delta=squared(prior.from,target)-squared(prior.point,target);
      total[equal(prior.point,prior.from)?'still':delta>0?'closer':delta<0?'farther':'equal']++;
    }
    if(j===10)break;
    sum=sum.map((x,i)=>x+target[i]);
    const m=row.motion;
    assert.equal(m.count,j);
    assert.deepEqual(m.from,center(...row.action.slice(2)));
    assert(Math.abs(m.gain-gain)<1e-10);
    assert(m.guess.every((x,i)=>Math.abs(x-sum[i]/j)<1e-9));
    assert(equal(m.point,m.from)||m.point.every((x,i)=>x===Math.round(m.from[i]+m.gain*(m.guess[i]-m.from[i]))));
    prior=m;
  }
  assert(total.closer+total.farther+total.equal>0);
  return total;
}

async function verifyStudio(out=null){
  const home=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'aim-studio-'));
  let app,calls=0;
  try{
    app=await openStudio({headless:true,seed:b=>({A:1101,B:1201})[b],file:path.join(home,'memory'),
      replayHome:home,decideOne:()=>{calls++;throw Error('No model allowed')}});
    const p=app.page,errors=[];
    p.setDefaultTimeout(9000);
    p.on('pageerror',()=>errors.push('page'));
    p.on('request',r=>{if(!r.url().startsWith('data:'))errors.push('network')});
    const click=id=>p.locator('#'+id).click();
    const waitToggle=on=>p.waitForFunction(v=>document.querySelector('#anticipate').getAttribute('aria-pressed')===v,String(on));
    await waitToggle(false);
    await p.evaluate(()=>document.getElementById('anticipate').click());await waitToggle(false);
    await click('anticipate');await waitToggle(true);
    await p.focus('#screen');await p.keyboard.type('d6e6');
    await p.waitForFunction(()=>!document.getElementById('run').disabled);
    await click('run');
    await p.waitForFunction(()=>document.querySelector('#local').textContent!=='0'&&!document.getElementById('run').disabled,
      null,{timeout:62000});
    assert.equal(calls,0);assert.equal(await p.textContent('#asked'),'0');
    assert.equal(await p.textContent('#local'),'10');
    assert.match(await p.textContent('#aim-info'),/已学 10 手/);
    if(out)await p.screenshot({path:path.join(out,'studio.png'),fullPage:true});
    assert.deepEqual(fs.readdirSync(home),[]);
    await click('export');await click('yes');
    await p.waitForFunction(()=>document.querySelector('#replay-status').textContent.includes('已导出前'));
    const dir=path.join(home,'ReflexLoop-Replays');
    const file=path.join(dir,fs.readdirSync(dir)[0]);
    const html=fs.readFileSync(file,'utf8'),totals=validate(html);
    const text=await p.textContent('#aim-totals');
    for(const [key,label] of Object.entries({closer:'更近',farther:'更远',still:'没移'}))
      assert(text.includes(label+' '+totals[key]));
    for(const width of [1280,870,390,320]){
      await p.setViewportSize({width,height:830});
      assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    }
    await p.click('[data-board=B]');
    await p.waitForFunction(()=>document.querySelector('#aim-info').textContent.includes('冻结 10 手'));
    assert(!await p.isVisible('#aim-totals'));
    await click('resetAim');await click('back');assert.match(await p.textContent('#aim-info'),/10 手/);
    await click('resetAim');await click('yes');
    await p.waitForFunction(()=>document.querySelector('#resetAim').hidden);
    assert.equal(await p.textContent('#count'),'1');
    await click('anticipate');await waitToggle(false);
    const context=await app.browser.newContext({offline:true,viewport:{width:1280,height:855}});
    const v=await context.newPage();
    v.on('pageerror',()=>errors.push('viewer'));
    const url=pathToFileURL(file).href;
    v.on('request',r=>{if(r.url()!==url&&!r.url().startsWith('data:'))errors.push('outside replay')});
    await v.goto(url);
    assert(!await v.isVisible('#motion'));
    const found=new Set();
    for(let j=1;j<10;j++){
      await v.locator('#history button').nth(j).click();
      await v.click('#first');
      assert(await v.isVisible('#preparation'));
      const sentence=await v.textContent('#motion');
      const key=sentence.includes('更近')?'closer':sentence.includes('更远')?'farther':'same';
      if(out&&!found.has(key)){
        await v.locator('#screen').evaluate(img=>img.decode());
        await v.screenshot({path:path.join(out,key+'.png'),fullPage:true});
      }
      found.add(key);
    }
    if(out){
      fs.copyFileSync(file,path.join(out,'practice.html'),fs.constants.COPYFILE_EXCL);
      console.log('Offline manual fixture',totals);
    }
    await context.close();assert.deepEqual(errors,[]);
  }finally{
    await app?.close();fs.rmSync(home,{recursive:true,force:true});
  }
}
if(process.argv.length===4&&process.argv[2]==='--save-fixture'){
  const out=path.resolve(process.argv[3]);
  fs.mkdirSync(out,{mode:0o700});
  verifyStudio(out).catch(e=>{console.error(e.stack.slice(0,720));process.exitCode=1});
}else{
  test('opt-in, actual mouse preparation, unchanged screenshots, records, new layout and reset',
    {timeout:85000},()=>verifyStudio());
}
