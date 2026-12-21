'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {discoverSwitches}=require('../switch-geometry.cjs');
const {encodePlane}=require('../sdk.cjs');
const {openSwitches}=require('./switch-fixture.cjs');
const {createMacOCRWorker}=require('../macos/ocr-worker.cjs');

function panel({left=false,n=3,scale=1,paint,dark=false}={}){
  const width=208*scale,height=(n*56+8)*scale;
  const [paper,rail,knob,ink]=dark?[0x151e22,0xdec492,0x282920,0xfeffff]:
    [0xf4f4ed,0x2d525f,0xe3d986,0x1d191a];
  const pixels=Buffer.alloc(width*height*3),lines=[],expected=[];
  const fill=(x,y,w,h,color)=>{
    for(let v=y;v<y+h;v++)for(let u=x;u<x+w;u++)pixels.writeUIntBE(color,3*(v*width+u),3);
  };
  fill(0,0,width,height,paper);
  for(let i=0;i<n;i++){
    const text='Entry '+i;
    const cy=(32+i*56)*scale;
    const l={text,confidence:.99,x:(left?126:20)*scale,y:cy-9*scale,width:54*scale,height:18*scale};
    lines.push(l);
    fill(l.x+1,l.y+1,l.width-2,l.height-2,ink);
    const x=(left?20:142)*scale,y=cy-10*scale;
    fill(x,y,44*scale,20*scale,rail);
    fill(x+(i%2?28:4)*scale,cy-6*scale,12*scale,12*scale,knob);
    expected.push({text,x,y,width:44*scale,height:20*scale});
  }
  paint?.({fill,ink,paper,knob,rail,rows:expected,lines});
  return {png:encodePlane({width,height,pixels}).png,scan:{width,height,lines},expected};
}

test('an unseen same-style family is found on either side at different scales without an ON convention',()=>{
  for(const options of [{},{left:true,n:2},{scale:2,dark:true},{n:16,left:true,dark:true}]){
    const {png,scan,expected}=panel(options);
    scan.lines.reverse();
    const bytes=Buffer.from(png);
    const result=discoverSwitches(png,scan);
    assert.deepEqual(result,expected);
    assert.ok(Object.isFrozen(result)&&result.every(Object.isFrozen));
    assert.deepEqual(png,bytes);
    assert.equal(scan.lines[0].text,expected.at(-1).text);
  }
});

test('missing rows, ambiguous alignment, low scores and repeated labels invalidate the entire inventory',()=>{
  for(const op of [
    ({lines})=>lines.pop(),
    ({lines})=>{lines[0].confidence=.89;},
    ({lines})=>{lines[1].text=lines[0].text;},
    ({lines})=>{lines[1].text='Ｅntry 0';},
    ({lines})=>{lines[2].text='';},
    ({lines})=>{lines[1].y-=23;},
    ({lines})=>{lines[0].width-=6;},
    ({lines})=>{lines[1].width=180;},
    ({lines})=>{lines[0].x=-1;},
    ({lines})=>{lines[1].x+=.5;},
    ({lines})=>{lines[0].width=Infinity;},
    s=>s.height+=1
  ]){
    const {png,scan}=panel();
    op(scan);
    assert.throws(()=>discoverSwitches(png,scan));
  }
  for(const n of [1,17]){
    const {png,scan}=panel({n});
    assert.throws(()=>discoverSwitches(png,scan),{code:'switch-count-mismatch'});
  }
});

test('one corrupted, split, obscured, flat or inconsistent component vetoes every proposal',()=>{
  for(const paint of [
    ({fill,paper})=>fill(142,22,44,20,paper),   // missing control
    ({fill,paper})=>fill(142,31,44,1,paper),    // split
    ({fill,paper})=>fill(154,31,1,1,paper),     // one covered pixel
    ({fill,paper})=>fill(20,23,54,18,paper),    // missing label
    ({fill,rail})=>fill(142,22,44,20,rail),     // flat tile
    ({fill,rail})=>fill(186,22,3,20,rail),      // inconsistent shape
    ({fill,knob})=>fill(170,26,12,12,knob),     // two thumbs
    ({fill,rail})=>fill(89,22,44,20,rail),      // rival control
    ({fill,ink})=>fill(180,38,1,1,ink),         // stray ink inside track
    ({fill,ink})=>fill(150,30,1,1,ink),         // occlusion inside thumb
    ({fill,ink})=>fill(173,22,1,1,ink),         // rail edge overlay
    ({fill,ink})=>fill(53,44,1,1,ink),          // outside any OCR line
    ({fill,ink})=>fill(19,24,1,1,ink),          // immediately adjacent label
    ({fill,ink})=>fill(0,0,1,1,ink),            // paper altered
    ({fill,ink})=>fill(3,15,1,60,ink)           // foreign separator
  ]){
    const {png,scan}=panel({paint});
    assert.throws(()=>discoverSwitches(png,scan));
  }
});

test('no accessor, proxy, sparse OCR array or malformed raster can supply a candidate',()=>{
  const {png,scan}=panel();
  let accessed=0;
  const bad=()=>{accessed++;return 1;};
  const lines=scan.lines.slice();
  Object.defineProperty(lines,0,{get:bad});
  const fake=[Object.defineProperty({...scan.lines[0]},'x',{get:bad}),...scan.lines.slice(1)];
  for(const value of [null,new Proxy(scan,{get:bad}),{...scan,lines},{...scan,lines:fake},
    {...scan,lines:new Array(3)},{...scan,lines:new Proxy(scan.lines,{get:bad})}]){
    assert.throws(()=>discoverSwitches(png,value));
  }
  for(const badImage of [null,new Proxy(png,{get:bad}),png.subarray(2),Buffer.alloc(8*1024*1024+1)]){
    assert.throws(()=>discoverSwitches(badImage,scan));
  }
  assert.equal(accessed,0);
});

let chromium;
try{({chromium}=require('playwright'));}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}
test('offline Mac cold starts use one full Apple Vision scan and match every control edge without any input',
  {skip:process.platform!=='darwin'||!chromium,timeout:90000},async t=>{
    const app=await openSwitches(),worker=createMacOCRWorker();
    t.after(async()=>{await worker.close();await app.close();});
    const [a,b,c,d]=['背景音乐','角色语音','战斗振动','消息提醒'];
    for(const [labels,bits] of [[[a,b,c],'000'],[[a,b,c],'100'],[[b,c,a],'110'],
      [[c,d,a,b],'1111'],[[c,d,a,b],'1010']]){
      await app.layout(labels.map((text,i)=>({text,on:bits[i]==='1'})));
      const png=await app.page.screenshot({type:'png',scale:'css'});
      const rows=discoverSwitches(png,await worker(png));
      const expected=(await app.read()).map(({on,...r})=>r);
      assert.deepEqual(rows,expected);
    }
    assert.deepEqual(await app.events(),[]);
    assert.equal(worker.stats().completed,5);
  });

test('a colour change alone cannot confirm a thumb movement',()=>{
  const {singleChange}=require('../switch-state.cjs');
  const first=panel(),repainted=panel({paint:({fill,knob})=>{
    fill(142,22,44,20,0x618099);
    fill(146,26,12,12,knob);
  }});
  const observed=frame=>{
    const rows=discoverSwitches(frame.png,frame.scan);
    return {rows,target:rows[0]};
  };
  assert.throws(()=>singleChange({clean:first.png},{clean:repainted.png},observed(first),observed(repainted)),
    {code:'switch-thumb-unchanged'});
});
