'use strict';
// Test harness for a private, reversible canvas. Only the fixture owner
// changes layouts and scores outcomes. No model or desktop connection.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {createHash}=require('node:crypto');
const {openSwitches}=require('./test/switch-fixture.cjs');
const {createMacOCRWorker}=require('./macos/ocr-worker.cjs');
const {createPixelPage,rgbPlane,encodePlane}=require('./sdk.cjs');
const {createSwitchPilot}=require('./switch-pilot.cjs');

// Scripted cold policy for this fixture. It has no answer table or host
// state. The fixture asks it only for transitions that require a change.
// Read the requested row, then scan that line for the rightmost ink run.
function teacher(ocr){
  return async({png,text},{signal})=>{
    const {lines}=await ocr(png,{signal});
    const matches=lines.filter(l=>l.text===text&&l.confidence>=.9);
    if(matches.length!==1)return {op:'stop'};
    const line=matches[0],{width,pixels}=rgbPlane(png);
    const y=line.y+(line.height>>1),pixel=x=>pixels.readUIntBE(3*(width*y+x),3);
    const paper=pixel(0);
    let end=width,start;
    while(end>0&&pixel(end-1)===paper)end--;
    start=end;
    while(start>0&&pixel(start-1)!==paper)start--;
    return start>line.x+line.width&&end>start?{op:'click',x:(start+end)>>1,y}:{op:'stop'};
  };
}
async function record(){
  const app=await openSwitches(),{page}=app,worker=createMacOCRWorker();
  let before,recognized=0,grants=0;
  const pictures=[],steps=[];
  async function picture(){
    const bytes=await page.screenshot({type:'png',scale:'css'});
    const image=encodePlane(rgbPlane(bytes)).png.toString('base64');
    let n=pictures.indexOf(image);
    if(n===-1)n=pictures.push(image)-1;
    return n;
  }
  const host=createPixelPage({page,context:'offline-preferences',reversibleSurface:true,
    authority:()=> 'private-preview',authorize:async()=>String(await app.epoch())});
  const pilot=createSwitchPilot({host,decide:teacher(worker),
    recognize:(png,options)=>{recognized++;return worker(png,options);},
    async permit({action,inventory}){
      grants++;
      // The owner guards the complete geometric whitelist only. No intent,
      // state, correct row or target word participates in this check.
      const rows=await app.read();
      if(inventory&&(rows.length!==inventory.length||!rows.every((r,i)=>
        ['x','y','width','height'].every(k=>r[k]===inventory[i][k]))))return false;
      const allowed=!action||rows.some(r=>Math.abs(action.x-r.x-r.width/2)<r.width/4&&
        Math.abs(action.y-r.y-r.height/2)<r.height/4);
      // Every control in this fixture uses the same renderer and the same
      // mapping of its boolean to the two appearances.
      return {allowed,uniformPolarity:true};
    },
    async review(){
      const after=await app.read();
      const changes=after.filter((r,i)=>before[i].on!==r.on);
      const row=changes[0];
      assert.equal(changes.length,1);
      return {text:row.text,from:!row.on,to:row.on,onlyTarget:true};
    }});
  const [a,b,c,d]=['背景音乐','角色语音','战斗振动','消息提醒'];
  const set=(names,bits)=>app.layout(names.map((text,i)=>({text,on:bits[i]==='1'})));
  async function turn(text,on,expected){
    before=await app.read();
    const index=await picture(),prev=(await app.events()).length,old=pilot.counts();
    const reads=recognized,g=grants;
    const result=await pilot.run({text,on,allowLocal:true,timeoutMs:30000});
    const final=await picture(),after=await app.read(),events=(await app.events()).slice(prev);
    assert.equal(result.status,expected,JSON.stringify(result));
    const changed=result.status==='changed';
    assert.equal(events.length,Number(changed));
    assert.equal(result.dispatched,changed);
    assert.equal(result.pendingHost,false);
    if(changed){
      assert.equal(events[0].text,text);assert.equal(events[0].trusted,true);
      assert.notEqual(index,final);
    }else assert.equal(index,final);
    assert.deepEqual(after,before.map(r=>changed&&r.text===text?{...r,on}:r));
    if(result.status==='already')assert.equal(after.find(r=>r.text===text).on,on);
    if(expected==='handoff')assert.equal(result.reason,'duplicate-switch-label');
    const now=pilot.counts();
    steps.push({text,on,before:index,after:final,status:result.status,route:result.route,stage:result.stage,
      reason:result.reason,click:events[0]??null,decisions:now.decisions-old.decisions,
      reviews:now.reviews-old.reviews,scans:recognized-reads,grants:grants-g});
  }
  try{
    await set([a,b,c],'000');
    await turn(a,true,'changed');
    await turn(a,false,'changed');
    await turn(b,true,'changed');
    await turn(b,true,'already');
    await turn(c,true,'changed');
    await set([b,c,a],'110');
    await turn(a,true,'changed');
    await set([c,d,a,b],'1111');
    await turn(d,false,'changed');
    await turn(d,false,'already');
    await turn(b,false,'changed');
    const activated=pilot.counts();
    assert.deepEqual([activated.decisions,activated.reviews,activated.shadows,
      activated.localChanges,activated.localSkips,activated.reader.requests],[3,3,1,4,2,3]);
    await set([c,a,a,b],'1100');
    await turn(a,false,'handoff');
    assert.deepEqual(steps.map(s=>s.stage),['observed','shadow',...Array(7).fill('active'),'cold']);
    assert.equal((await app.events()).length,7);
    assert.equal(worker.stats().completed,recognized+3);
    assert.equal(grants,18);
    return {steps,pictures};
  }finally{pilot.close();host.close();await worker.close();await app.close();}
}
function render(trace){
  const template=fs.readFileSync(path.join(__dirname,'templates','switch-demo.template.html'),'utf8');
  const data=JSON.stringify(trace).replace(/</g,'\\u003c');
  const html=template.replace('__TRACE__',()=>data);
  const digest=createHash('sha256').update(html.split('<script>')[1].split('</script>')[0]).digest('base64');
  return html.replace('__HASH__',digest);
}
if(require.main===module){
  if(process.argv.length!==3||fs.existsSync(process.argv[2]))throw Error('Usage: node switch-demo.cjs NEW.html');
  record().then(trace=>{
    fs.writeFileSync(process.argv[2],render(trace),{mode:0o600,flag:'wx'});
    console.log(JSON.stringify(trace.steps.map(({text,on,status,route,stage,scans})=>({text,on,status,route,stage,scans}))));
  }).catch(e=>{console.error(e.message);process.exitCode=1;});
}
module.exports={record,render};
