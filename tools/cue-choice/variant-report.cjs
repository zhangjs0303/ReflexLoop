'use strict';
// Render only the synthetic, twelve-turn fixture. Validation catches
// accidental edits. It does not establish provenance for arbitrary logs.
const {createHash}=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {rgbPlane}=require('./sdk.cjs');
const {checkedEffect}=require('./variant-effect.cjs');
function render(data){
  const {steps,pictures,scans,reused}=data;
  assert.deepEqual(Object.keys(data).sort(),['pictures','reused','scans','steps']);
  assert.ok(Array.isArray(steps)&&steps.length===12&&Array.isArray(pictures)&&pictures.length===13);
  assert.ok(Number.isSafeInteger(scans)&&scans>=3&&Number.isSafeInteger(reused)&&reused>=0&&scans+reused===36);
  const frames=pictures.map(s=>{
    assert.ok(typeof s==='string'&&s.length<512000&&/^[A-Za-z0-9+/]+=*$/.test(s));
    const bytes=Buffer.from(s,'base64');
    const frame=rgbPlane(bytes);
    assert.ok(bytes.toString('base64')===s&&frame.width===960&&frame.height===540);
    return frame;
  });
  const modes='learn learn shadow shadow shadow shadow disambiguate disambiguate local local learn local'.split(' ');
  const seen=new Set(),targets=new Map(),cues=new Map();
  const locations=[104,270,104,270,104,270,436,104,270,436,104,270];
  steps.forEach((s,i)=>{
    assert.deepEqual(Object.keys(s).sort(),'accepted after before cue dispatched granted mode moved route taps target x y'.split(' '));
    const name=i===10?'LAPS':i%2===0?'REPLAY':'TICKETS';
    assert.equal(s.target,name);
    assert.equal(s.x,480);assert.equal(s.y,locations[i]);assert.equal(s.mode,modes[i]);
    assert.equal(s.route,modes[i]==='local'?'local':'agent');
    assert.equal(s.moved,i>=6&&i!==10);
    assert.ok(s.dispatched===true&&s.accepted===true&&s.granted===true);
    assert.deepEqual(s.taps,['mousedown','mouseup','click'].map(type=>({type,x:s.x,y:s.y,trusted:true})));
    for(const k of [s.cue,s.before,s.after]){assert.ok(Number.isSafeInteger(k)&&frames[k]);seen.add(k);}
    if(cues.has(name))assert.equal(s.cue,cues.get(name));
    cues.set(name,s.cue);
    const proof=checkedEffect(frames[s.before],frames[s.after],{x:96,y:s.y-64,width:768,height:128});
    if(targets.has(name))assert.equal(proof,targets.get(name));
    targets.set(name,proof);
  });
  assert.equal(seen.size,13);assert.equal(steps[8].before,steps[9].before);
  const a=frames[cues.get('REPLAY')].pixels,b=frames[cues.get('TICKETS')].pixels;
  let n=0;
  for(let i=0;i<a.length;i+=3)if(a.readUIntBE(i,3)!==b.readUIntBE(i,3))n++;
  assert.equal(n,16);
  const template=fs.readFileSync(path.join(__dirname,'templates','variant-view.html'),'utf8').replace(/\r\n/g,'\n');
  const html=template.replace('__TRACE__',()=>JSON.stringify(data).replace(/</g,'\\u003c'));
  const script=html.split('<script>')[1].split('</script>')[0];
  return html.replace('__HASH__',createHash('sha256').update(script).digest('base64'));
}
if(require.main===module){
  if(process.argv.length!==4)throw Error('Usage: node variant-report.cjs INPUT.json NEW.html');
  const data=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
  fs.writeFileSync(process.argv[3],render(data),{flag:'wx',mode:0o600});
}
module.exports={render};
