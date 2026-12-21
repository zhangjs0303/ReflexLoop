'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {rgbPlane,encodePlane}=require('../sdk.cjs');
const {pairTeacher,pairTargetTeacher}=require('../teacher.cjs');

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

const select=text=>({op:'select',text});
test('the label teacher gets the same clean pixels as the point teacher in an independent request',async()=>{
  const f=frame(),calls=[],sig=signal();
  f.cue=annotate(f.cue,'secret-history');
  f.png=annotate(f.png,'secret-now');
  f.expected='secret-label';
  f.inventory=['secret-choice'];
  const adapter=response=>({async decide(...args){calls.push(args);return response;}});
  assert.deepEqual(await pairTeacher(adapter(click(1,4)))(f),click(1,1));
  const original=Object.freeze(select('E\u0301lan  一·二.wav'));
  const reply=await pairTargetTeacher(adapter(original))(f,{signal:sig,reference:'secret-reference'});
  assert.deepEqual(reply,original);
  assert.notEqual(reply,original);
  assert.equal(calls.length,2);
  const [[point],[view,opts]]=calls;
  assert.equal(calls[1].length,2);
  assert.deepEqual(Reflect.ownKeys(view).sort(),['goal','height','png','width']);
  assert.deepEqual(Reflect.ownKeys(opts),['signal']);
  assert.equal(opts.signal,sig);
  assert.deepEqual([view.width,view.height],[7,8]);
  assert.deepEqual(view.png,point.png);
  assert.notEqual(view.png.buffer,point.png.buffer);
  assert.equal(view.png.length,view.png.buffer.byteLength);
  assert(!view.png.includes('secret')&&!view.png.includes('tEXt'));
  assert.match(view.goal,/top 3 rows.*previous screen.*read-only.*bottom 5 rows.*current screen.*exact full label/);
  assert.doesNotMatch(view.goal,/secret|coordinates|click|x=|y=|inventory/i);
  assert(view.goal.endsWith(f.goal));
});

test('selection preserves label text literally and rejects out-of-contract strings without retrying',async()=>{
  for(const text of ['a'.repeat(256),'Case  Sensitive!','e\u0301','é','🐟','甲　乙','A.B — 04']){
    const decide=pairTargetTeacher({decide:()=>select(text)});
    assert.deepEqual(await decide(frame()),select(text));
  }
  for(const text of [null,undefined,{},[],99,true,new String('a'),'',' ',' a','a ','\u00a0a','a\u3000',
    'a'.repeat(257),'a\0b','a\tb','a\nb','a\rb','a\u007fb','a\u0085b','a\u200bb','a\u202db',
    'a\u2067b','a\ufeffb','a\ud800b','a\udfffb','a\u2028b','a\u2029b']){
    let calls=0;
    const decide=pairTargetTeacher({decide(){calls++;return select(text);}});
    assert.deepEqual(await decide(frame()),stop);
    assert.equal(calls,1);
  }
});

test('label protocol rejects getters, extra keys, alternative actions and non-record replies',async()=>{
  const record=select('Example');
  let reads=0;
  const trap=()=>{reads++;return 'Example';};
  for(const raw of [stop,click(1,4),null,JSON.stringify(record),[record],Object.create(record),
    Object.assign(Object.create(null),record),{op:'select'},{op:'type',text:'Example'},
    {...record,x:1},{...record,[Symbol('private')]:1},Object.defineProperty({...record},'hidden',{value:1}),
    Object.defineProperty({...record},'text',{get:trap}),Object.defineProperty({...record},'op',{get:trap}),
    Object.defineProperty({...record},'then',{get:trap}),
    new Proxy(record,{get:trap,ownKeys:trap,getPrototypeOf:trap})]){
    let calls=0;
    const decide=pairTargetTeacher({decide(){calls++;return raw;}});
    assert.deepEqual(await decide(frame()),stop);
    assert.equal(calls,1);
  }
  assert.equal(reads,0);
});

test('a label cannot survive an invalid image, cancellation, changed input, or failed request',async()=>{
  let calls=0;
  const request=pairTargetTeacher({decide(){calls++;return select('A');}});
  assert.deepEqual(await request(frame(),{signal:AbortSignal.abort()}),stop);
  assert.deepEqual(await request({...frame(),cue:picture(6,3,1)}),stop);
  assert.deepEqual(await request({...frame(),png:Buffer.alloc(64)}),stop);
  assert.equal(calls,0);
  for(const mode of ['abort','cue','png','failure']){
    const f=frame(),ctl=new AbortController();
    let n=0;
    const decide=pairTargetTeacher({async decide(){
      n++;
      if(mode==='abort')ctl.abort();
      else if(mode==='failure')throw Error('unavailable');
      else f[mode][0]^=1;
      return select('A');
    }});
    assert.deepEqual(await decide(f,{signal:ctl.signal}),stop);
    assert.equal(n,1);
  }
});
