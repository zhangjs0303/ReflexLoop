'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {rgbPlane,encodePlane}=require('../sdk.cjs');
const {pairTeacher}=require('../teacher.cjs');

const stop={op:'stop'},click=(x,y)=>({op:'click',x,y});
const signal=()=>new AbortController().signal;
function picture(width,height,seed){
  const pixels=Buffer.alloc(width*height*3);
  for(let i=0;i<pixels.length;i++)pixels[i]=(seed+31*i)%256;
  return encodePlane({width,height,pixels}).png;
}
// Create a valid ancillary tEXt chunk without relying on a newer Node CRC API.
function annotate(png,secret){
  const body=Buffer.from('tEXtComment\0'+secret);
  const chunk=Buffer.alloc(body.length+8);
  chunk.writeUInt32BE(body.length-4);
  body.copy(chunk,4);
  let crc=0xffffffff;
  for(const b of body){
    crc^=b;
    for(let j=0;j<8;j++)crc=(crc>>>1)^(crc&1?0xedb88320:0);
  }
  chunk.writeUInt32BE(~crc>>>0,chunk.length-4);
  return Buffer.concat([png.subarray(0,33),chunk,png.subarray(33)]);
}
const frame=()=>({cue:picture(7,3,19),png:picture(7,5,127),
  goal:'Choose the visible match for the previous cue.',width:7,height:5});

test('one read-only request contains exactly the two RGB planes, no hints or PNG metadata',async()=>{
  const input=frame(),abort=signal(),calls=[];
  input.cue=annotate(input.cue,'previous-secret');
  input.png=annotate(input.png,'current-secret');
  input.answer='hidden-answer';
  input.options=['hidden-inventory'];
  const original={cue:Buffer.from(input.cue),png:Buffer.from(input.png)};
  let reads=0,other=0;
  Object.defineProperty(input,'hint',{get(){reads++;}});
  const vision={decide(...args){calls.push(args);return Promise.resolve(click(6,7));},
    verify(){other++;},act(){other++;}};
  const answer=await pairTeacher(vision)(input,{signal:abort,reference:'hidden-reference'});
  assert.deepEqual(answer,click(6,4));
  assert.deepEqual([calls.length,reads,other],[1,0,0]);
  const [view,opts]=calls[0];
  assert.equal(calls[0].length,2);
  assert.deepEqual(Reflect.ownKeys(view).sort(),['goal','height','png','width']);
  assert.deepEqual(Reflect.ownKeys(opts),['signal']);
  assert.equal(opts.signal,abort);
  assert.equal(view.width,7);
  assert.equal(view.height,8);
  assert.ok(view.goal.endsWith(input.goal));
  assert.match(view.goal,/y=0\.\.2.*previous screen.*read-only.*y=3\.\.7.*current screen.*full image/);
  assert.doesNotMatch(view.goal,/secret|hidden-|answer|inventory/);
  assert(!view.png.includes('secret')&&!view.png.includes('tEXt'));
  assert.equal(view.png.buffer.byteLength,view.png.length);
  const stacked={width:7,height:8,pixels:Buffer.concat([rgbPlane(input.cue).pixels,rgbPlane(input.png).pixels])};
  assert.deepEqual(rgbPlane(view.png),stacked);
  assert.deepEqual(view.png,encodePlane(stacked).png);
  assert.deepEqual([input.cue,input.png],[original.cue,original.png]);
});

test('only in-bounds integer coordinates below the seam translate, with no scaling or clipping',async()=>{
  for(const [x,y,result] of [[0,3,click(0,0)],[6,7,click(6,4)],[3,4,click(3,1)],
    [0,0,stop],[6,2,stop],[0,-1,stop],[1,8,stop],[7,3,stop],[-1,4,stop],[0,3.5,stop],
    [.5,4,stop],['2',3,stop],[2,'4',stop],[NaN,3,stop],[5,Infinity,stop],[5,2n,stop]]){
    let n=0;
    const decide=pairTeacher({decide(){n++;return click(x,y);}});
    assert.deepEqual(await decide(frame(),{signal:signal()}),result);
    assert.equal(n,1);
  }
});

test('malformed requests, mismatched geometry and unreadable images never reach the teacher',async()=>{
  let n=0;
  const decide=pairTeacher({decide(){n++;return click(1,3);}});
  for(const patch of [
    {cue:null},{png:Buffer.alloc(70)},{cue:frame().cue.subarray(0,-1)},
    {cue:picture(6,3,1)},{png:picture(7,6,55)},{width:8},{height:4},{height:5.5},
    {height:0},{goal:''},{goal:'  '},{goal:'bad\0goal'},{goal:'a'.repeat(999)},
    {width:1,height:4100,cue:picture(1,4100,1),png:picture(1,4100,2)}
  ])assert.deepEqual(await decide({...frame(),...patch}),stop);
  let read=false;
  const trap=Object.defineProperty(frame(),'png',{get(){read=true;return frame().png;}});
  assert.deepEqual(await decide(trap),stop);
  assert.deepEqual(await decide(null),stop);
  assert.deepEqual(await decide(frame(),{signal:{aborted:false}}),stop);
  assert.deepEqual(await decide(frame(),{signal:AbortSignal.abort()}),stop);
  assert.equal(read,false);
  assert.equal(n,0);
});

test('extra keys, accessors, proxies, non-click replies and teacher failures are not retried',async()=>{
  let inspected=0;
  const trap=()=>{inspected++;return 4;};
  const point=click(1,4);
  for(const reply of [undefined,null,true,stop,{op:'select',text:'hint'},JSON.stringify(point),[point],
    {op:'click',x:1},Object.create(point),Object.assign(Object.create(null),point),
    {...point,extra:1},{...point,[Symbol('hidden')]:1},Object.defineProperty({...point},'hidden',{value:1}),
    Object.defineProperty({...point},'y',{get:trap}),Object.defineProperty({...point},'then',{get:trap}),
    new Proxy(point,{get:trap,ownKeys:trap,getPrototypeOf:trap})]){
    let n=0;
    const decide=pairTeacher({decide(){n++;return reply;}});
    assert.deepEqual(await decide(frame()),stop);
    assert.equal(n,1);
  }
  assert.equal(inspected,0);
  for(const fault of [()=>{throw Error('unavailable');},async()=>{throw Error('cancelled');}]){
    let n=0;
    const decide=pairTeacher({decide(){n++;return fault();}});
    assert.deepEqual(await decide(frame()),stop);
    assert.equal(n,1);
  }
});

test('abort and frame drift invalidate an otherwise valid late decision',async()=>{
  for(const change of ['abort','cue','png','request','goal','replacement']){
    const ctl=new AbortController(),f=frame();
    let resolve,captured,n=0;
    const work=pairTeacher({decide(view){captured=view;n++;return new Promise(done=>{resolve=done;});}});
    const pending=work(f,{signal:ctl.signal});
    if(change==='abort')ctl.abort();
    else if(change==='request')captured.png[0]^=1;
    else if(change==='replacement')f.png=Buffer.from(f.png);
    else if(change==='goal')f.goal='Other goal';
    else f[change][0]^=1;
    resolve(click(3,4));
    assert.deepEqual(await pending,stop);
    assert.equal(n,1);
  }
});
