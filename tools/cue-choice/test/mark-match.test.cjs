'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {matchesInk,anchorRow}=require('../mark-match.cjs');
const {createSwitchPilot}=require('../switch-pilot.cjs');
const {setup,edit}=require('./transfer-fixture.cjs');
const {rgbPlane,encodePlane}=require('../sdk.cjs');
function patch(){
  const ref=Buffer.alloc(16*16*3,30);
  for(let y=2;y<=13;y++)ref.fill(180,(16*y+7)*3,(16*y+10)*3);
  return ref;
}
test('tolerance is bounded in position, contrast, dose and count',()=>{
  const ref=patch();
  assert.equal(anchorRow(ref,16,16),2);
  const ok=changes=>{
    const actual=Buffer.from(ref);
    for(const [x,y,e] of changes)for(let c=0;c<3;c++)actual[(y*16+x)*3+c]+=Array.isArray(e)?e[c]:e;
    return matchesInk(actual,ref,16,16);
  };
  assert.ok(ok([]));assert.ok(ok([[6,6,10],[7,7,-10]]));
  assert.ok(!ok([[6,6,[7,-7,2]]]));assert.ok(!ok([[6,6,11]]));
  assert.ok(!ok([[7,7,13]]));assert.ok(!ok([[3,7,1]]));assert.ok(!ok([[8,8,1]]));
  assert.ok(!ok([[0,0,1]]));
  const line=Array.from({length:17},(_,i)=>[6+(i%2),3+(i>>1),1]);
  assert.ok(ok(line.slice(0,16)));assert.ok(!ok(line));
  assert.equal(matchesInk(Buffer.alloc(3),ref,16,16),false);
});
test('no drift by chained small steps',()=>{
  const ref=patch(),copy=Buffer.from(ref);
  let value=Buffer.from(ref);
  for(let i=1;i<=15;i++){
    for(let c=0;c<3;c++)value[3*(16*7+7)+c]--;
    assert.equal(matchesInk(value,ref,16,16),i<=10);
  }
  assert.deepEqual(ref,copy);
});
test('a change outside the learned patch stays fatal even with a one-bit difference',async t=>{
  const {s,teach,request}=setup(t,{build:o=>createSwitchPilot({...o,edgeTolerance:true})});
  await teach();s.after=()=>s.png=edit(s.png,8,8);
  const r=await request('TONE',true);
  assert.equal(r.status,'inspect');assert.equal(s.clicks.length,4);
});
test('a one-bit difference inside flat ink is not an antialiased edge',async t=>{
  const {s,teach,request}=setup(t,{build:o=>createSwitchPilot({...o,edgeTolerance:true})});
  await teach();s.after=()=>{
    const a=rgbPlane(s.png);a.pixels[3*(900*358+90)]^=1;s.png=encodePlane(a).png;
  };
  const r=await request('TONE',true);
  assert.equal(r.status,'inspect');assert.equal(r.reason,'mark-unknown-appearance');
});
test('tolerance is opt-in for paired marks only',()=>{
  for(const args of [{edgeTolerance:true},{edgeTolerance:1},{edgeTolerance:'no',pairedMarks:true}]){
    assert.throws(()=>createSwitchPilot(args),/invalid-switch-pilot/);
  }
});
