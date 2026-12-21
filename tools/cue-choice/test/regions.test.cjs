'use strict';
// Synthetic RGB glyphs and a deterministic reader. No application or OS input.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {performance}=require('node:perf_hooks');
const {setImmediate:nextTurn}=require('node:timers/promises');
const {encodePlane,rgbPlane}=require('../sdk.cjs');
const {createRegionTargets}=require('../regions.cjs');

const width=192,height=144;
const boxes=()=>[12,74].map(y=>({x:16,y,width:80,height:36}));
const words=['','ALPHA','BETA','GAMMA','DELTA'];
const rows=(regions,ids)=>regions.map((b,i)=>({...b,text:words[ids[i]]}));
function patch({width:w,height:h},id){
  const pixels=Buffer.alloc(3*w*h,230);
  for(let y=10;y<23;y++)for(let x=9;x<46;x++)if((x-9)%7<4){
    pixels.writeUIntBE((id<<16)+0x1820,3*(y*w+x),3);
  }
  return pixels;
}
function frame(version,{regions=boxes(),ids=[1,2],backdrop=14,pixel}={}){
  const pixels=Buffer.alloc(3*width*height,backdrop);
  regions.forEach((r,i)=>{
    const part=patch(r,ids[i]),stride=r.width*3;
    for(let j=0;j<r.height;j++)
      part.copy(pixels,3*((r.y+j)*width+r.x),j*stride,(j+1)*stride);
  });
  if(pixel)pixels[3*(pixel.y*width+pixel.x)+2]^=1;
  return {...encodePlane({width,height,pixels}),version};
}
function scan(png){
  const {width:w,height:h,pixels}=rgbPlane(png);
  const id=pixels[3*(10*w+9)];
  return {width:w,height:h,lines:[{x:6,y:6,width:45,height:20,text:words[id],confidence:.98}]};
}
function reader(t,config={}){
  const read=createRegionTargets({regions:boxes,recognize:scan,...config});
  t.after(()=>read.close());
  return read;
}

test('recognition sees only the approved rectangles; moving and swapping them rebinds text to current boxes',async t=>{
  let live=boxes(),grants=0;
  const calls=[];
  const read=reader(t,{
    regions(){grants++;return live;},
    recognize(png){calls.push(Buffer.from(png));return scan(png);}
  });
  const one=frame(1);
  const result=await read(one);
  assert.deepEqual(result,rows(live,[1,2]));
  assert.equal(calls.length,2);
  for(const png of calls){
    const {width:w,height:h,pixels}=rgbPlane(png);
    assert.deepEqual([w,h],[80,36]);
    assert.deepEqual(pixels,patch(live[0],pixels[3*(10*w+9)]));
  }
  Reflect.set(result[0],'text','tampered');
  assert.deepEqual(await read(one),rows(live,[1,2]));
  live=live.map((b,i)=>({...b,x:62+i*12,y:b.y+21}));
  const shifted=frame(2,{regions:live,ids:[2,1],backdrop:73});
  assert.deepEqual(await read(shifted),rows(live,[2,1]));
  assert.deepEqual(await read(shifted),rows(live,[2,1]));
  assert.equal(grants,4);
  assert.equal(calls.length,2);
  const {scans,reused,rechecks}=read.stats();
  assert.deepEqual([scans,reused,rechecks],[2,2,2]);
  await assert.rejects(read(shifted));
});

test('one low-bit change outside the text but inside its rectangle forces only that crop to be read again',async t=>{
  const calls=[];
  const read=reader(t,{recognize(png){
    const result=scan(png);calls.push(result.lines[0].text);return result;
  }});
  await read(frame(1));
  await read(frame(2,{pixel:{x:14,y:20}})); // Outside the approved list.
  assert.equal(calls.length,2);
  const changed=frame(3,{pixel:{x:91,y:100}}); // Bottom row, outside glyphs.
  assert.deepEqual(await read(changed),rows(boxes(),[1,2]));
  assert.deepEqual(calls.slice(2),['BETA']);
  assert.deepEqual(await read(frame(4,{ids:[3,2]})),rows(boxes(),[3,2]));
  assert.ok(calls.includes('GAMMA'));
});

test('a changed decision surface cannot be rechecked, even with identical target crops',async t=>{
  for(const reason of ['outside','order','withdraw','move']){
    let live=boxes();
    const read=reader(t,{regions:()=>live});
    const one=frame(1);
    await read(one);
    if(reason==='order')live.reverse();
    if(reason==='withdraw')live.length=0;
    if(reason==='move')live[0].x++;
    await assert.rejects(read(reason==='outside'?frame(1,{backdrop:15}):one));
    live=boxes();
    await assert.rejects(read(one));
    assert.equal(read.stats().rechecks,0);
  }
});

test('expired revisions, incorrect extents and damaged inputs never reach OCR',async t=>{
  const read=reader(t);
  await read(frame(3));
  for(const version of [0,-1,2,1.5,'4',Number.MAX_SAFE_INTEGER+1])await assert.rejects(read(frame(version)));
  await assert.rejects(read({...frame(4),width:width+1}));
  await assert.rejects(read({...frame(5),png:Buffer.alloc(100)}));
  assert.equal(read.stats().scans,2);
});

test('authorization is necessary before processing any region and cannot mutate the fresh screenshot',async t=>{
  const [a,b]=boxes();
  for(const regions of [
    ()=>[],()=>[a],()=>[a,{...b,y:30}],()=>[a,{...b,x:-1}],()=>[a,{...b,width:width+1}],
    ()=>[a,{...b,x:1.5}],()=>[a,{...b,text:'answer'}],({png})=>{png[0]^=1;return boxes();}
  ]){
    let attempts=0;
    const read=reader(t,{regions,recognize(png){attempts++;return scan(png);}});
    const input=frame(1);
    await assert.rejects(read(input));
    assert.deepEqual(input,frame(1));
    assert.equal(attempts,0);
  }
});

test('malformed, weak, clipped, duplicate or visually unsupported labels reject the whole inventory',async t=>{
  for(const change of [
    s=>{s.width++;},s=>{s.lines.length=0;},s=>{s.lines.push({...s.lines[0]});},
    ...[{x:1},{y:1},{x:34},{y:15},{x:54,width:12},{x:NaN},{text:''},{text:' BETA'},
      {text:'ＡＬＰＨＡ'},{text:'ALPHA'},{text:'A\nB'},{confidence:.899},{confidence:1.1},
      {confidence:NaN}].map(p=>s=>Object.assign(s.lines[0],p))
  ]){
    const read=reader(t,{recognize(png){
      const s=scan(png);
      if(s.lines[0].text==='BETA')change(s);
      return s;
    }});
    await assert.rejects(read(frame(1)));
    assert.equal(read.stats().entries,0);
  }
});

test('a failed mixed hit and miss never installs the newly computed rows',async t=>{
  const calls=[];
  let corrupt=true;
  const read=reader(t,{recognize(png){
    const s=scan(png),line=s.lines[0];calls.push(line.text);
    if(corrupt&&line.text==='GAMMA')line.text='ＡＬＰＨＡ';
    return s;
  }});
  await read(frame(1));
  await assert.rejects(read(frame(2,{ids:[1,3]})));
  corrupt=false;
  assert.deepEqual(await read(frame(3,{ids:[1,3]})),rows(boxes(),[1,3]));
  assert.equal(calls.filter(x=>x==='GAMMA').length,2);
});

test('cancellation before or during recognition cannot commit a partial list',async t=>{
  const controller=new AbortController();
  let calls=0;
  const read=reader(t,{async recognize(png){
    if(++calls===2)controller.abort();
    return scan(png);
  }});
  await assert.rejects(read(frame(1),{signal:AbortSignal.abort()}));
  assert.equal(calls,0);
  await assert.rejects(read(frame(2),{signal:controller.signal}));
  assert.equal(calls,2);
  assert.equal(read.stats().entries,0);
  assert.equal(read.stats().bytes,0);
});

test('a late callback cannot repopulate cleared memory or overlap a replacement scan',{timeout:4000},async t=>{
  let start,release;
  const began=new Promise(resolve=>{start=resolve;});
  const read=reader(t,{recognize(png){
    const answer=scan(png);
    if(release)return answer;
    return new Promise(resolve=>{release=()=>resolve(answer);start();});
  }});
  const pending=read(frame(1));
  await began;
  read.clear();
  await assert.rejects(pending);
  assert.ok(read.stats().busy);
  await assert.rejects(read(frame(2)));
  assert.equal(read.stats().scans,1);
  release();
  await nextTurn();
  assert.equal(read.stats().busy,false);
  assert.equal(read.stats().entries,0);
  assert.deepEqual(await read(frame(3)),rows(boxes(),[1,2]));
  assert.equal(read.stats().scans,3);
});

test('mutating the crop or the caller frame during recognition leaves no partial cache',async t=>{
  for(const target of ['crop','frame']){
    const input=frame(1);
    const read=reader(t,{async recognize(png){
      const result=scan(png);
      if(result.lines[0].text==='BETA')(target==='crop'?png:input.png)[0]^=1;
      return result;
    }});
    await assert.rejects(read(input));
    assert.equal(read.stats().entries,0);
    assert.equal(read.stats().bytes,0);
  }
});

test('a cache hit cannot silently renew an older label or extend the recheck deadline',async t=>{
  let now=0;
  t.mock.method(performance,'now',()=>now);
  const read=reader(t,{ttlMs:1000});
  await read(frame(1));
  now=999;
  await read(frame(2));
  assert.equal(read.stats().reused,2);
  now=1000;
  await assert.rejects(read(frame(2)));
  assert.equal(read.stats().entries,0);
  await read(frame(3));
  assert.equal(read.stats().scans,4);
});

test('storage bound, clear and close keep old observations from surviving into later reads',async t=>{
  const tiny=reader(t,{maxBytes:1});
  await tiny(frame(1));
  await tiny(frame(2));
  assert.equal(tiny.stats().scans,4);
  assert.equal(tiny.stats().entries,0);
  assert.ok(tiny.stats().bytes<=1);
  const read=reader(t);
  await read(frame(1));
  assert.equal(read.stats().entries,2);
  await read.clear();
  assert.equal(read.stats().bytes,0);
  await assert.rejects(read(frame(1)));
  await read(frame(2));
  assert.equal(read.stats().scans,4);
  await read.close();
  assert.ok(read.stats().closed);
  assert.equal(read.stats().entries,0);
  await assert.rejects(read(frame(3)));
});
