'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {readPixelColumn}=require('../pixel-labels.cjs');
const {rgbPlane,encodePlane}=require('../sdk.cjs');
const {createSwitchPilot}=require('../switch-pilot.cjs');
const {setup,image}=require('./transfer-fixture.cjs');
const labels=['BASS','LEAD','TONE','WAVE'].map((text,i)=>({text,x:139,y:122+108*i,width:128,height:40,confidence:i===2?.5:1}));
async function check(edit){
  let n=0;
  const rows=await readPixelColumn(image(0),async buf=>{
    if(!n++)return {lines:structuredClone(labels),width:900,height:570};
    const {width,height}=rgbPlane(buf);
    assert.deepEqual([width,height],[168,80]);
    const scan={width,height,lines:[{...labels[2],x:20,y:20,confidence:1}]};
    edit(scan);return scan;
  });
  assert.equal(n,2);
  assert.equal(rows[2].text,'TONE');
}
test('a single exact strong crop confirms the original OCR label',()=>check(()=>{}));
for(const [what,edit] of [
  ['uncertain',r=>r.lines[0].confidence=.5],['case change',r=>r.lines[0].text='Tone'],
  ['shifted',r=>r.lines[0].y=33],['duplicate',r=>r.lines.push({...r.lines[0]})],
  ['truncated',r=>r.lines[0].width=60],['wrong dimensions',r=>r.width++]
])test('reject crop on '+what,()=>assert.rejects(check(edit),{code:'ambiguous-pixel-labels'}));
for(const dx of [0,4])test('inner decorations offset '+dx,async()=>{
  const a=rgbPlane(image(0));
  for(const cy of [142,250,358]){
    for(let j=-12;j<12;j++)for(let i=-12;i<12;i++){
      const pos=3*((cy+j)*900+90+dx+i);
      a.pixels.writeUIntBE(i>=-8&&i<=-4&&j>=-6&&j<=6?0x161616:0xbaff41,pos,3);
    }
  }
  const go=()=>readPixelColumn(encodePlane(a).png,async()=>({
    width:900,height:570,lines:labels.map(l=>({...l,confidence:1}))}));
  if(dx)await assert.rejects(go(),{code:'unknown-pixel-column'});
  else assert.deepEqual((await go()).map(r=>r.compact.width),[52,52,52,52]);
});
for(const mode of ['teacher','local'])test('transfer-only '+mode+' cannot learn and must have a calibration',async t=>{
  const {s,pilot,teach,show,run}=setup(t);
  const cold=await run(0,{transferMode:mode});
  assert.equal(cold.reason,'transfer-needs-calibration');
  assert.equal(s.reads,0);assert.equal(s.clicks.length,0);
  await teach();show(3);
  const shadows=pilot.counts().shadows;
  const result=await run(3,{transferMode:mode});
  assert.equal(result.status,'changed');assert.equal(s.reads,mode==='teacher'?8:6);
  assert.equal(pilot.counts().shadows,shadows);
});
test('teacher refusal cannot turn into a local answer or input',async t=>{
  const {s,teach,show,run}=setup(t,{build(options){
    const read=options.readState;
    return createSwitchPilot({...options,readState:q=>q.text==='SOLO'||q.text==='ECHO'||q.text==='MUTE'?{op:'stop'}:read(q)});
  }});
  await teach();show(3);
  const result=await run(3,{transferMode:'teacher'});
  assert.equal(result.reason,'teacher-declined');assert.equal(s.clicks.length,3);
});
test('peer geometry on a matching frame must be authorized again before observation',async t=>{
  const {s,request}=setup(t,{build(options){
    const recognize=require('../pixel-labels.cjs').createPixelLabels({recognize:options.recognize});
    return createSwitchPilot({...options,recognize,learnFromPeers:true});
  }});
  assert.equal((await request('BASS',true)).stage,'observed');
  s.onGrant=g=>{g.allowed=false;};
  const denied=await request('LEAD',true);
  assert.equal(denied.status,'handoff');
  assert.deepEqual([s.clicks.length,s.reads,s.scans],[1,2,1]);
});
