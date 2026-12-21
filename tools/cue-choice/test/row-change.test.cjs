'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {encodePlane}=require('../sdk.cjs');
const {compareRowChange,describeRowChange}=require('../row-change.cjs');

// Draw an independent, synthetic three-row panel. Edits address known
// pixels in the drawing, never the boxes returned by the detector.
function panel(inverse=false){
  const width=320,height=210,base=Buffer.alloc(3*width*height,222),lines=[];
  function paint(x,y,w,h,v){
    for(let i=y;i<y+h;i++)base.fill(v,3*(i*width+x),3*(i*width+x+w));
  }
  function caption(text,x,y){
    lines.push({text,x,y,width:36,height:18,confidence:.99});
    for(let j=0;j<36;j+=6)paint(x+j,y,3,18,28);
  }
  caption('Heading',120,6);
  for(let i=0;i<3;i++){
    const y=52+56*i;
    caption(['Oak','Elm','Ash'][i],64,y-9);
    paint(32,y-12,24,24,80);
    paint(124,y-6,160,12,49);
  }
  if(inverse)for(let i=0;i<base.length;i++)base[i]=255-base[i];
  // Each edit changes a single channel across n adjacent distinct pixels.
  function image(edits=[]){
    const pixels=Buffer.from(base);
    for(const [x,y,n=8,delta=48,channel=1] of edits){
      for(let j=0;j<n;j++){
        const k=3*(y*width+x+j)+channel;
        pixels[k]+=pixels[k]<128?delta:-delta;
      }
    }
    return encodePlane({width,height,pixels}).png;
  }
  return (changes,restore=[])=>({
    before:image(),changed:image(changes),restored:image(restore),scan:{width,height,lines}
  });
}

function check(input,status,region=null){
  const result=compareRowChange(input);
  assert.equal(result.status,status);
  assert.deepEqual(result.region,region);
  assert.deepEqual(Object.keys(result).sort(),['counts','region','status']);
  const message=describeRowChange(result);
  assert.doesNotMatch(message,/undefined|NaN/);
  if(region)assert.ok(message.includes(region.text)&&message.includes(region.part==='compact'?'小框':'长条'));
  assert.ok(result.counts&&Object.keys(result.counts).length);
  for(const [name,value] of Object.entries(result.counts)){
    assert.doesNotMatch(name,/click|grant|permission|authorized|action|target|image|png|screenshot/i);
    assert.ok(Number.isSafeInteger(value)&&value>=0);
  }
  return result.counts;
}

test('one fully restored mark or strip is attributed without returning images or an action',()=>{
  for(const inverse of [false,true]){
    const draw=panel(inverse);
    check(draw([[40,108,8,16,0]]),'single-region',{text:'Elm',part:'compact'});
    check(draw([[144,164,16,60,2]]),'single-region',{text:'Ash',part:'track'});
    check(draw([[40,52,4],[40,53,4]]),'single-region',{text:'Oak',part:'compact'});
  }
});

test('unmodified frames and insufficient contrast or area are not evidence',()=>{
  const draw=panel();
  check(draw([]),'no-change');
  check(draw([[40,108,7,80]]),'weak');
  check(draw([[40,108,12,15]]),'weak');
});

test('the second region may be on the same row or on a different row',()=>{
  const draw=panel();
  check(draw([[40,108],[144,108]]),'multiple');
  check(draw([[40,108],[40,164]]),'multiple');
  const counts=check(draw([[40,108],[40,164,1,1]]),'multiple');
  assert.deepEqual(counts,{rows:3,regions:2,changedPixels:9,strong:8,outside:0,residual:0});
});

test('a one-channel drift outside the box, edited heading or altered label vetoes attribution',()=>{
  const draw=panel();
  for(const outside of [[0,0,1,1],[56,108,1,1],[120,8],[64,108]])
    check(draw([[40,108],outside]),'outside');
});

test('restoration is exact even when the residual change is just one level',()=>{
  const draw=panel();
  for(const residue of [[40,108],[40,108,1,1],[319,209,1,1]])
    check(draw([[40,108]],[residue]),'not-restored');
});

test('missing layout and mismatched image dimensions cannot identify a region',()=>{
  const input=panel()([[40,108]]);
  check({...input,scan:{...input.scan,lines:[]}},'no-layout');
  const other=encodePlane({width:319,height:210,pixels:Buffer.alloc(319*210*3)}).png;
  for(const field of ['changed','restored'])
    assert.throws(()=>compareRowChange({...input,[field]:other}));
});
