'use strict';
// Private request/response worker for reflexloop_switch.py. No HTTP listener,
// GUI APIs, shell commands, model imports or credentials. One pilot per pipe.
const {createSwitchPilot}=require('./switch-pilot.cjs');
const {once}=require('node:events');
const MAX=8*1024*1024,LIMIT=12*1024*1024;
const need=b=>{if(!b)throw Error('invalid-switch-port');};
const record=v=>v&&Object.getPrototypeOf(v)===Object.prototype;
const shape=(o,keys)=>record(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
async function* messages(){
  const buffer=Buffer.alloc(LIMIT);let size=0;
  for await(const chunk of process.stdin){
    let start=0;
    while(start<chunk.length){
      const i=chunk.indexOf(10,start),end=i===-1?chunk.length:i;
      need(size+end-start<=LIMIT);
      size+=chunk.copy(buffer,size,start,end);start=end+1;
      if(i===-1)break;
      const s=buffer.toString('utf8',0,size);
      const m=JSON.parse(s);
      need(record(m)&&Buffer.from(s,'utf8').equals(buffer.subarray(0,size)));
      buffer.fill(0,0,size);size=0;
      yield m;
    }
  }
  need(size===0);
}
function frame(m){
  need(shape(m,['png','version'])&&typeof m.png==='string'&&m.png.length<=4*Math.ceil(MAX/3));
  const png=Buffer.from(m.png,'base64');
  need(png.length<=MAX&&png.toString('base64')===m.png);
  return {png,version:m.version};
}
async function main(){
  const input=messages();let serial=0,visit=0;
  async function send(data){
    const line=JSON.stringify(data)+'\n';need(Buffer.byteLength(line)<=LIMIT);
    if(!process.stdout.write(line))await once(process.stdout,'drain');
  }
  async function ask(kind,data){
    const seq=++serial;
    await send({kind,seq,data});
    const {value:m}=await input.next();
    need(shape(m,['seq','answer'])&&m.seq===seq);
    return m.answer;
  }
  const {value:c}=await input.next();
  need(shape(c,['op','edgeTolerance','learnFromPeers','pixelLabels'])&&
    typeof c.pixelLabels==='boolean'&&c.op==='open');
  const host={
    context:'private-worker',sessionKey:'one-process',guardedInput:true,reversibleSurface:true,
    capture:async()=>frame(await ask('capture',{})),
    async act(before,action,{commit}){
      // This commit permits writing a proposal to the private pipe ONLY.
      // Python separately pins the image, visit and dispatch deadline and
      // requires the real host's synchronous commit before actual input.
      need(commit()===true);
      return frame(await ask('propose',{action,version:before.version}));
    }
  };
  const scan=png=>ask('recognize',{png:png.toString('base64')});
  const recognize=c.pixelLabels?require('./pixel-labels.cjs').createPixelLabels({recognize:scan}):scan;
  const pilot=createSwitchPilot({host,pairedMarks:true,watchVisit:()=>visit,
    edgeTolerance:c.edgeTolerance,learnFromPeers:c.learnFromPeers,
    recognize,
    readState:({png,text})=>ask('readState',{png:png.toString('base64'),text}),
    permit:data=>ask('permit',data)});
  await send({ready:true});
  while(true){
    const {value:m,done}=await input.next();
    if(done||m.op==='close')break;
    need(shape(m,['op','visit','request'])&&['set','prepare'].includes(m.op)&&Number.isSafeInteger(m.visit)&&m.visit>=visit);
    visit=m.visit;
    const r=m.op==='prepare'?await pilot.prepare(m.request):await pilot.run(m.request);
    // Distinguish pipe authorization from an actual input attempt.
    const {dispatch,dispatched,attempted,...info}=r;
    await send({result:info,proposed:dispatched});
    if(r.pendingHost||r.status==='inspect')return;
  }
  pilot.close();
}
if(require.main===module)main().then(()=>{process.stdin.destroy();},()=>{
  process.exitCode=1;process.stdin.destroy();
});
