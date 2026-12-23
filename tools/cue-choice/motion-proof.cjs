'use strict';
const fs=require('node:fs'),path=require('node:path');
const {createHash}=require('node:crypto');
const {record}=require('./word-route.cjs');
const {rgbPlane}=require('./sdk.cjs');
function pack({steps,pictures,calibration,motion},frames){
  function index(i){
    const image=pictures[i];
    if(!frames.includes(image))frames.push(image);
    return frames.indexOf(image);
  }
  const turns=steps.map(({label,x,y,route,animation})=>{
    const {pin,final,receipt,change}=animation;
    const [a,b]=[pin,final].map(i=>rgbPlane(Buffer.from(pictures[i],'base64')));
    let diff=0;
    for(let i=0;i<a.pixels.length;i+=3){
      if(a.pixels.readUIntBE(i,3)===b.pixels.readUIntBE(i,3))continue;
      const u=i/3%a.width,v=Math.floor(i/3/a.width);
      if(u<14||u>=90||v<14||v>=38)throw Error('unexpected-change');
      diff++;
    }
    if(diff!==(change?calibration.points:0))throw Error('phase-mismatch');
    return {label,x,y,route,pin:index(pin),final:index(final),receipt:index(receipt),diff};
  });
  if(turns.filter(t=>t.diff>0).length!==motion.crossPhase)throw Error('inconsistent-count');
  return {turns,calibration,motion};
}
function render(...traces){
  const frames=[],runs=traces.map(trace=>pack(trace,frames));
  const trace=JSON.stringify({runs,frames}).replace(/</g,'\\u003c');
  const body=fs.readFileSync(path.join(__dirname,'templates','motion-proof.template.html'),'utf8')
    .replace('__TRACE__',()=>trace);
  const hash=createHash('sha256').update(body.split('<script>')[1].split('</script>')[0]).digest('base64');
  return body.replace('__HASH__',hash);
}
if(require.main===module){
  if(process.argv.length!==3||fs.existsSync(process.argv[2]))throw Error('Usage: node motion-proof.cjs NEW.html');
  record({animated:true}).then(trace=>{
    fs.writeFileSync(process.argv[2],render(trace),{flag:'wx',mode:0o600});
    console.log(JSON.stringify({calibration:trace.calibration,motion:trace.motion}));
  }).catch(e=>{console.error(e.message);process.exitCode=1;});
}
module.exports={render};
