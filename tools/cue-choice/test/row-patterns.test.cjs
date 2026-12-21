'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {encodePlane,rgbPlane}=require('../sdk.cjs');
const {findRowPatterns}=require('../row-patterns.cjs');
const {render}=require('../inspect.cjs');

// All pixels and OCR lines are synthetic. The fixture knows what it drew,
// while the reader gets only PNG bytes and a shuffled list of text boxes.
function panel({count=4,flip=false,scale=1,compact=true,track=true,blank=false}={}){
  const width=564*scale,height=(112+62*count)*scale;
  const pixels=Buffer.alloc(width*height*3),lines=[],expected=[];
  const box=(x,y,w,h)=>({x:(flip?564-x-w:x)*scale,y:y*scale,width:w*scale,height:h*scale});
  const paint=(r,color,cut=0)=>{
    for(let y=0;y<r.height;y++){
      const inset=Math.max(0,cut*scale-Math.min(y,r.height-y-1));
      for(let x=inset;x<r.width-inset;x++)
        pixels.writeUIntBE(color,3*((r.y+y)*width+r.x+x),3);
    }
  };
  // A faint weave prevents exact background-colour assumptions.
  for(let y=0;y<height;y++)for(let x=0;x<width;x++)
    pixels.writeUIntBE(0xdde8ee+0x010101*((x+3*y)%5),3*(y*width+x),3);
  function label(r,text,confidence){
    lines.push({...r,text,confidence});
    for(let i=0;i<r.width;i+=5*scale)paint({...r,x:r.x+i,width:2*scale},0x21364d);
  }
  // Extra text is unrelated to the repeated control rows.
  for(let j=0;j<2;j++)for(let i=0;i<10;i++){
    const r=box(12+55*i,j===0?14:height/scale-26,30,12);
    label(r,'Nav '+(10*j+i),i%3?.98:.57);
  }
  for(let i=0;i<count;i++){
    const cy=83+62*i,text='R'+(i+1);
    const l=box(185,cy-10,40,20),small=box(151,cy-13,26,26),long=box(249,cy-8,218,16);
    label(l,text,.99);
    if(compact){
      paint(small,0x31445a,5);
      paint(box(153,cy-11,22,22),i%2?0x675195:0x17556a,4);
    }
    if(track){
      paint(long,0x1c3241,5);
      paint(box(253,cy-5,210,10),0x2e8d90,3);
    }
    expected.push({text,label:l,compact:small,track:long,side:flip?'right':'left'});
  }
  if(blank)pixels.fill(232);
  return {png:encodePlane({width,height,pixels}).png,scan:{width,height,lines:lines.reverse()},expected};
}

function checkBox(found,actual){
  assert.ok(Object.isFrozen(found));
  for(const key of ['x','y','width','height'])assert.ok(Number.isSafeInteger(found[key]));
  // Require both axes to cover the intended object. A marker covering
  // only one end of a rail, or an entire row, would fail this check.
  for(const [pos,len] of [['x','width'],['y','height']]){
    const a=actual[pos],b=found[pos],endA=a+actual[len],endB=b+found[len];
    const overlap=Math.min(endA,endB)-Math.max(a,b);
    assert.ok(overlap>=.7*actual[len]&&overlap>=.7*found[len],JSON.stringify({found,actual}));
  }
}

test('read-only row proposals bind both shapes to their own label amid unrelated OCR',()=>{
  for(const options of [{},{flip:true,count:3},{count:5,scale:2},{flip:true,scale:2}]){
    const {png,scan,expected}=panel(options);
    const input=Buffer.from(png),original=JSON.stringify(scan);
    const rows=findRowPatterns(png,scan);
    assert.ok(Array.isArray(rows)&&Object.isFrozen(rows));
    assert.equal(rows.length,expected.length);
    for(const want of expected){
      const row=rows.find(r=>r.text===want.text);
      assert.ok(row&&Object.isFrozen(row));
      assert.equal(row.side,want.side);
      for(const field of ['label','compact','track'])checkBox(row[field],want[field]);
      for(const field of ['on','checked','action','click','point','authorized'])assert.ok(!(field in row));
    }
    assert.deepEqual(png,input);
    assert.equal(JSON.stringify(scan),original);
  }
});

test('short runs, invented text on a blank screen and missing shapes produce no proposals',()=>{
  for(const options of [{count:1},{count:2},{blank:true},{track:false},{compact:false}]){
    const {png,scan}=panel(options);
    assert.deepEqual(findRowPatterns(png,scan),[],JSON.stringify(options));
  }
});

test('a three-row proposal cannot rely on repeated names or weak OCR',()=>{
  for(const edit of [ls=>{ls[1].text=ls[0].text;},ls=>{ls[1].confidence=.4;}]){
    const {png,scan}=panel({count:3});
    edit(scan.lines);
    assert.deepEqual(findRowPatterns(png,scan),[]);
  }
});

test('inspection displays proposals separately without upgrading them to matched controls',async()=>{
  const {png,scan}=panel();
  scan.lines.at(-1).text='<b>Archive</b>';
  const {html,summary}=await render(png,scan);
  assert.equal(summary.patternRows,4);
  assert.equal(summary.patternBoxes,8);
  assert.equal(summary.rectangles,0);
  assert.equal(summary.matched,false);
  assert.ok(html.includes('&lt;b&gt;Archive&lt;/b&gt;'));
  assert.ok(!html.includes('<b>Archive</b>'));
});

test('a focused export uses original OCR, excluding peripheral pixels and unrelated text',async()=>{
  const {png,scan,expected}=panel();
  const inside=await render(png,scan,false,true);
  const all=await render(png,scan);
  assert.deepEqual(inside.summary,all.summary);
  assert.ok(all.html.includes('Nav 12')&&!inside.html.includes('Nav 12'));
  assert.ok(inside.html.includes('整图读出 24 行'));
  for(const row of expected)assert.ok(inside.html.includes('>'+row.text+'<'));
  const data=inside.html.match(/data:image\/png;base64,([A-Za-z0-9+/=]+)/g);
  assert.equal(data.length,1);
  const focused=rgbPlane(Buffer.from(data[0].split(',')[1],'base64')),original=rgbPlane(png);
  const {x,y}=expected[0].compact;
  assert.equal(focused.width,expected[0].track.x+expected[0].track.width-x);
  assert.equal(focused.height,expected.at(-1).compact.y+expected.at(-1).compact.height-y);
  for(let i=0;i<focused.height;i++){
    const start=3*((y+i)*original.width+x),bytes=focused.width*3;
    assert.deepEqual(focused.pixels.subarray(i*bytes,(i+1)*bytes),original.pixels.subarray(start,start+bytes));
  }
  const weak=panel({count:3});
  weak.scan.lines[1].confidence=.3;
  await assert.rejects(render(weak.png,weak.scan,false,true),/invalid-inspection/);
});

test('misaligned rows, overlapping OCR, out-of-bounds geometry and a missing name abstain',()=>{
  for(const edit of [
    ls=>{ls[1].x+=32;},
    ls=>{ls.push({...ls[0],text:'overlap'});},
    ls=>{ls[2].y-=18;},
    ls=>{ls.splice(0,1);}
  ]){
    const {png,scan}=panel({count:3});edit(scan.lines);
    assert.deepEqual(findRowPatterns(png,scan),[]);
  }
  const {png,scan}=panel();
  assert.throws(()=>findRowPatterns(png,{...scan,height:scan.height+1}),/bad-row-scan/);
  scan.lines[0].width=scan.width;
  assert.throws(()=>findRowPatterns(png,scan),/bad-row-line/);
});
