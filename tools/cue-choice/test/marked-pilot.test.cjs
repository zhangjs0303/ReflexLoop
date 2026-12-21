'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {EventEmitter}=require('node:events');
const {rgbPlane,encodePlane,createPixelPage}=require('../sdk.cjs');
const {record,render}=require('../marked-demo.cjs');
const {createSwitchPilot}=require('../switch-pilot.cjs');
const {readMarks}=require('../mark-labels.cjs');
const html=fs.readFileSync(path.join(__dirname,'../samples/marked.html'),'utf8').replace(/\r\n/g,'\n');
const trace=JSON.parse(html.split('const {steps,pictures}=')[1].split(';\n')[0]);
const at=i=>Buffer.from(trace.pictures[i],'base64');
const original=()=>at(trace.steps[0].before);
const names=['BASS','LEAD','TONE','WAVE'];
const scan=()=>({width:900,height:570,lines:names.map((text,i)=>({
  text,confidence:1,x:139,y:122+108*i,width:128,height:40}))});
function change(png,x,y){
  const image=rgbPlane(png);image.pixels[3*(y*900+x)]^=1;return encodePlane(image).png;
}

function setup(t){
  const s={png:original(),epoch:1,clicks:[],reads:0,grants:0,scans:0,user:'owner'};
  const page=new EventEmitter(),main={};
  page.viewportSize=()=>({width:900,height:570});page.isClosed=()=>false;page.mainFrame=()=>main;
  page.screenshot=async()=>Buffer.from(s.png);
  page.mouse={click:async(x,y)=>{
    const i=(y-142)/108;
    assert.equal(x,90);assert.ok(names[i]);s.clicks.push([x,y]);s.epoch++;
    const frame=rgbPlane(s.png),example=rgbPlane(original()),lit=rgbPlane(at(trace.steps[0].after));
    const sign=frame.pixels[3*(900*y+x)+1]===255?-1:1;
    for(let v=131;v<153;v++)for(let j=3*(900*v+79);j<3*(900*v+101);j++){
      frame.pixels[j+3*900*i*108]+=sign*(lit.pixels[j]-example.pixels[j]);
    }
    s.png=encodePlane(frame).png;
    if(s.fault)s.png=s.fault(s.png,x,y);
  }};
  const host=createPixelPage({page,context:'tester',reversibleSurface:true,
    authority:()=>s.user,authorize:()=>String(s.epoch)});
  const pilot=createSwitchPilot({host,pairedMarks:true,
    recognize(){s.scans++;return scan();},
    permit({action,inventory,operation}){
      assert.equal(inventory.length,4);
      assert.ok(inventory.every((r,i)=>!Object.hasOwn(r,'state')&&r.text===names[i]&&r.x===64&&r.y===116+108*i));
      if(action)assert.ok(inventory.some(r=>r.x+26===action.x&&r.y+26===action.y));
      return {allowed:true,uniformPolarity:true,verifiedMarks:++s.grants!==s.refuse,
        ...(operation?{allowObservation:true}:{})};
    },
    readState(data){
      assert.deepEqual(Object.keys(data).sort(),['png','text']);
      const {png,text}=data;
      const on=rgbPlane(png).pixels[3*((142+108*names.indexOf(text))*900+90)+1]===255;
      return {op:'observed',text,on:++s.reads===s.lie?!on:on};
    }});
  t.after(()=>{pilot.close();host.close();});
  const run=(index,on,allowLocal=true)=>pilot.run({text:names[index],on,allowLocal});
  const teach=async(shadow=true)=>{
    for(const [i,on,stage] of [[0,true,'observed'],[0,false,'shadow'],...(shadow?[[1,true,'active']]:[])]){
      const r=await run(i,on);assert.equal(r.stage,stage,JSON.stringify(r));
    }
  };
  return {s,pilot,run,teach};
}

test('one round trip plus a separate shadow allows a new row, no-op and unseen combinations',async t=>{
  const {s,pilot,run,teach}=setup(t);await teach();
  for(const [i,on,status] of [[2,true,'changed'],[2,true,'already'],[3,true,'changed'],[1,false,'changed']]){
    const r=await run(i,on);assert.deepEqual([r.route,r.status],['local',status]);
  }
  assert.equal(s.scans,1);assert.equal(s.reads,6);assert.equal(s.clicks.length,6);
  assert.equal(pilot.counts().shadows,1);
  assert.ok(rgbPlane(s.png).pixels.equals(rgbPlane(at(trace.steps[6].after)).pixels));
  assert.equal((await run(2,false,false)).route,'agent');
});
test('a repeated source does not count as independent transfer',async t=>{
  const {teach,run}=setup(t);await teach(false);
  assert.equal((await run(0,true)).stage,'shadow');
  assert.equal((await run(0,false)).stage,'shadow');
});
test('held-out teacher disagreement prevents a local action',async t=>{
  const {s,teach,run}=setup(t);await teach(false);s.lie=5;
  const r=await run(1,true);
  assert.deepEqual([r.reason,r.stage,s.clicks.length],['switch-shadow-disagreement','cold',2]);
});
test('a conflicting reading on the same pending image is not accepted as a no-op',async t=>{
  const {s,run}=setup(t);
  assert.equal((await run(0,true)).stage,'observed');
  s.lie=3;
  const r=await run(0,false);
  assert.deepEqual([r.reason,r.stage,s.clicks.length],['switch-shadow-disagreement','cold',1]);
});
test('explicit mark approval is mandatory even when the existing pilot grants are true',async t=>{
  for(const refuse of [1,2,3]){
    const {s,run}=setup(t);s.refuse=refuse;
    assert.equal((await run(0,true)).reason,'mark-inventory-not-approved');assert.equal(s.clicks.length,0);
  }
  const {s,teach,run}=setup(t);await teach();s.refuse=s.grants+2;
  assert.equal((await run(2,true)).reason,'mark-inventory-not-approved');assert.equal(s.clicks.length,3);
});
test('pixel changes before dispatch, including a rail or another state, veto reuse',async t=>{
  for(const [x,y] of [[0,0],[372,142],[90,358],[83,249],[120,448]]){
    const {s,teach,run}=setup(t);await teach();s.png=change(s.png,x,y);s.epoch++;
    const r=await run(2,true);
    assert.deepEqual([r.stage,r.status,r.dispatched,s.clicks.length],['cold','handoff',false,3]);
  }
});
test('a wrong result after input freezes the session instead of clicking again',async t=>{
  for(const [x,y] of [[372,142],[90,358],[0,0]]){
    const {s,teach,run}=setup(t);await teach();s.fault=png=>change(png,x,y);
    const r=await run(2,true);
    assert.equal(r.status,'inspect');assert.equal(r.dispatched,true);
    assert.equal((await run(2,true)).reason,'needs-reset');assert.equal(s.clicks.length,4);
  }
});
test('the very first click cannot teach a joint change, even with a positive state reader',async t=>{
  const {s,run}=setup(t);s.fault=png=>change(png,350,142);
  const r=await run(0,true);
  assert.deepEqual([r.status,r.reason,s.reads],['inspect','mark-outside-effect',1]);
});
test('the re-read has to match visible marks on the source, with no second pass for a clean label',async()=>{
  const png=original(),bytes=Buffer.from(png);
  const weak=scan();weak.lines.forEach((l,i)=>Object.assign(l,{x:63,y:115+i*108,width:205,height:55,confidence:.5,text:'• '+l.text}));
  const seen=await readMarks(png,weak,img=>{
    assert.ok(!rgbPlane(img).pixels.equals(rgbPlane(png).pixels));return scan();
  });
  assert.equal(seen.length,4);assert.deepEqual(bytes,png);
  assert.deepEqual(await readMarks(png,weak,()=>weak),[]);
  assert.equal((await readMarks(png,scan(),()=>assert.fail())).length,4);
  weak.lines[0].confidence=1;weak.lines[1].confidence=1;
  assert.deepEqual(await readMarks(png,weak,()=>assert.fail()),[]);
});
test('the bundled screenshots reconstruct exactly, including the refusal and the skipped click',()=>{
  assert.equal(render(trace),html);
  assert.deepEqual(trace.steps.map(s=>s.teacherReads),[2,2,2,0,0,0,0,0]);
  assert.equal(trace.steps.filter(s=>s.click?.trusted).length,6);
  assert.deepEqual(trace.steps.map(s=>s.pixels),[484,484,484,484,0,484,484,0]);
  assert.equal(trace.steps[7].reason,'mark-layout-changed');
});
let chromium;
try{({chromium}=require('playwright'));}catch(e){if(process.env.REPLAY_VIEWER||e.code!=='MODULE_NOT_FOUND')throw e;}
test('real headless clicks on an isolated mixer with native Apple Vision',
  {skip:!chromium||process.platform!=='darwin',timeout:90000},async()=>{
    const r=await record();
    assert.deepEqual(r.steps.map(s=>[s.route,s.status,s.click]),trace.steps.map(s=>[s.route,s.status,s.click]));
  });
