'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createOCRTargets}=require('../target-ocr.cjs');
const {createTargetRouter}=require('../target-router.cjs');
const {image}=require('./raster.cjs');
const {draw,click,pairs}=require('./visual-match.test.cjs');

// No OCR process, real screenshot or account. The visible marks only model
// contrast. The fake observations exercise the local OCR wire format.
const denied={code:'ocr-targets-unavailable'};
const width=128,height=64,version='revision-7';
const png=image(width,height,(x,y)=>x>=15&&x<40&&y%20>=8&&y%20<12?[0,0,0]:[255,255,255]);
const frame=()=>({png:Buffer.from(png),width,height,version});
const boxes=()=>[20,40].map(y=>({x:8,y,width:110,height:20}));
const scan=()=>({width,height,lines:['Müller','王·五','Müller'].map((text,i)=>({
  text,x:12,y:4+i*20,width:31,height:11,confidence:.9
}))});
const reader=(regions=boxes,recognize=scan,opts={})=>createOCRTargets({regions,recognize,...opts});
const expected=()=>boxes().map((r,i)=>({text:i?'Müller':'王·五',...r}));

test('only complete authorized controls are returned, preserving host order and full geometry',async()=>{
  const signal=new AbortController().signal,input=frame(),calls=[];
  const read=reader(async (...args)=>{
    calls.push('regions');
    assert.deepEqual(args,[input,{signal}]);
    assert.notEqual(args[0].png,input.png);
    return boxes();
  },async (...args)=>{
    calls.push('scan');
    assert.deepEqual(args,[input.png,{signal}]);
    assert.notEqual(args[0],input.png);
    const s=scan();
    s.lines[0].confidence=.1; // Unrelated reference, outside both controls.
    s.lines.reverse();
    return s;
  });
  assert.deepEqual(await read(input,{signal}),expected());
  assert.deepEqual(calls,['regions','scan']);
});

test('a local OCR engine alone cannot authorize anything',async()=>{
  for(const config of [undefined,null,{recognize:scan},{regions:boxes},{regions:boxes,recognize:scan,goal:'pick'},
    {recognize:scan,regions:boxes()},{recognize:new Proxy(scan,{}),regions:boxes}])
    assert.throws(()=>createOCRTargets(config),denied);
  for(const minConfidence of [null,Infinity,NaN,-.1,1.01,'0.9',false])
    assert.throws(()=>reader(boxes,scan,{minConfidence}),denied);
});

test('invalid or mismatched frames fail before permission or recognition',async()=>{
  let calls=0;
  const read=reader(()=>{calls++;return boxes();},()=>{calls++;return scan();});
  for(const patch of [{version:-1},{version:null},{version:''},{width:width-1},{height:height-1},
    {goal:'unexpected'},{png:png.subarray(0,-3)},{png:new Proxy(png,{})}]){
    await assert.rejects(read({...frame(),...patch}),denied);
  }
  assert.equal(calls,0);
});

test('reject incomplete, overbroad or overlapping grants before scanning',async()=>{
  let calls=0;
  for(const change of [
    ()=>[],()=>Array(129).fill(boxes()[0]),()=>null,
    list=>{delete list[1];return list;},
    list=>{list[1].y--;return list;},
    ...[{x:-1},{height:1},{width:1},{y:4.5},{width:121},{text:'not allowed'}].map(patch=>
      list=>{Object.assign(list[0],patch);return list;})
  ]){
    const read=reader(()=>change(boxes()),()=>{calls++;return scan();});
    await assert.rejects(read(frame()),denied);
  }
  assert.equal(calls,0);
});

test('each granted control requires exactly one wholly contained, visible line',async()=>{
  for(const change of [
    s=>s.lines.splice(1,1),
    s=>s.lines.push({...s.lines[1],text:'other'}),
    s=>{s.lines[1].x=7;}, // Straddles one edge.
    s=>{s.lines[1].y=34;}, // Straddles two controls.
    s=>{s.lines[1].x=72;}, // All white despite a confident label.
    s=>{s.lines[1].y=24.5;},
    s=>{s.lines[1].width=0;},
    s=>{s.lines[0].height=17;}, // A heading extends onto an option.
    s=>{s.lines.push(...Array(254).fill(s.lines[0]));},
    s=>{s.width++;},s=>{s.height--;},
    s=>{s.lines[1].guess=true;},s=>{s.goal='pick';}
  ]){
    const read=reader(boxes,()=>{const s=scan();change(s);return s;});
    await assert.rejects(read(frame()),denied);
  }
});

test('threshold is inclusive and never substitutes the strongest of two lines',async()=>{
  for(const confidence of [.89999,1.01,-.3,NaN,Infinity,'1',undefined]){
    const read=reader(boxes,()=>{const s=scan();s.lines[1].confidence=confidence;return s;});
    await assert.rejects(read(frame()),denied);
  }
  assert.deepEqual(await reader()(frame()),expected());
  await assert.rejects(reader(boxes,scan,{minConfidence:.95})(frame()),denied);
  const two=scan();
  two.lines.push({...two.lines[1],confidence:.01});
  await assert.rejects(reader(boxes,()=>two)(frame()),denied);
});

test('literal matching rejects duplicates, ambiguous normalization and control characters',async()=>{
  for(const text of ['Müller','Ｍüller','Mu\u0308ller','',1,null,' 王','王 ','王\u202E甲',
    '王\u0000甲','王\n甲','\ud800','A'.repeat(257)]){
    const read=reader(boxes,()=>{const s=scan();s.lines[1].text=text;return s;});
    await assert.rejects(read(frame()),denied);
  }
});

test('a proxy, accessor, sparse array or thenable is never used as observed data',async()=>{
  let touches=0;
  const touch=()=>{touches++;throw Error('unexpected access');};
  const proxy=x=>new Proxy(x,{get:touch,ownKeys:touch,getPrototypeOf:touch});
  const accessor=(x,k)=>Object.defineProperty(x,k,{enumerable:true,get:touch});
  for(const regions of [()=>proxy(boxes()),()=>[proxy(boxes()[0])],()=>accessor(boxes(),0),
    ()=>accessor(boxes(),'then'),()=>[accessor(boxes()[0],'x')]])
    await assert.rejects(reader(regions)(frame()),denied);
  for(const recognize of [()=>proxy(scan()),()=>accessor(scan(),'then'),()=>accessor(scan(),'lines'),
    ()=>({...scan(),lines:proxy(scan().lines)}),()=>({...scan(),lines:[proxy(scan().lines[1])]}),
    ()=>({...scan(),lines:accessor(scan().lines,1)}),()=>({...scan(),lines:[accessor(scan().lines[1],'text')]})])
    await assert.rejects(reader(boxes,recognize)(frame()),denied);
  assert.equal(touches,0);
});

test('grants are copied before OCR and changed images cannot be reused',async()=>{
  const grant=boxes();
  const result=await reader(()=>grant,()=>{grant[0].x=99;return scan();})(frame());
  assert.deepEqual(result,expected());
  const input=frame();
  await assert.rejects(reader(({png})=>{png.fill(0);return boxes();})(input),denied);
  await assert.rejects(reader(boxes,bytes=>{bytes.fill(0);return scan();})(input),denied);
  assert.deepEqual(input,frame());
  await assert.rejects(reader(boxes,()=>{input.png.fill(0);return scan();})(input),denied);
});

test('abort before or during either asynchronous callback returns no stale targets',{timeout:3000},async()=>{
  for(const stage of ['before','regions','recognize']){
    const ctl=new AbortController(),calls=[];
    let release;
    const wait=new Promise(resolve=>{release=resolve;});
    function answer(name,value){
      calls.push(name);
      if(stage!==name)return value;
      queueMicrotask(()=>ctl.abort());
      return wait;
    }
    const read=reader(()=>answer('regions',boxes()),()=>answer('recognize',scan()));
    if(stage==='before')ctl.abort();
    await assert.rejects(read(frame(),{signal:ctl.signal}),denied);
    release(stage==='regions'?boxes():scan());
    assert.deepEqual(calls,stage==='before'?[]:stage==='regions'?['regions']:['regions','recognize']);
  }
});

test('neither OCR errors nor the current target leak through failures',async()=>{
  for(const callback of [()=>{throw Error('private-name');},async()=>{throw Error('private-name');}]){
    await assert.rejects(reader(boxes,callback)(frame()),denied);
    await assert.rejects(reader(callback)(frame()),denied);
  }
});

test('the public target router re-reads live authorization before a learned click',async()=>{
  let pin,serial=0,index,scans=0,decisions=0,actions=0,checks=0;
  const host={
    context:'isolated-preview',reversibleSurface:true,
    capture:()=>pin,
    act(current,action){
      assert.equal(pin,current);
      actions++;
      const row=pairs[index][0];
      assert.deepEqual(action,click(row));
      return pin={version:++serial,png:draw(index,row)};
    }
  };
  const readTargets=createOCRTargets({
    regions({version}){
      assert.equal(version,pin.version);
      if(index===6)return [];
      return Array.from({length:5},(_,i)=>({x:0,y:144+48*i,width:224,height:48}));
    },
    recognize(){
      scans++;
      return {width:224,height:384,lines:Array.from({length:5},(_,i)=>({
        text:'glyph-'+i,x:20,y:click(i).y-9,width:30,height:18,confidence:1
      }))};
    }
  });
  const router=createTargetRouter({host,readTargets,
    decide(){decisions++;return {op:'select',text:'glyph-'+pairs[index][0]};},
    checkOutcome({after,target}){
      checks++;
      return target.text==='glyph-'+pairs[index][0]&&after.equals(draw(index,pairs[index][0]));
    }
  });
  for(index=0;index<7;index++){
    pin={version:++serial,png:draw(index)};
    const result=await router.run({scope:'offline',goal:'upper',allowLocal:index>=5});
    if(index===6)assert.notEqual(result.status,'selected');
    else assert.deepEqual([result.status,result.route],['selected',index===5?'local':'agent']);
  }
  assert.deepEqual([scans,decisions,actions,checks],[6,5,6,6]);
});
