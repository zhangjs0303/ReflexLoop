'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {remote}=require('../src/sheet-link.cjs');
const {trace,toolPrefix,handoff}=require('../src/sheet-session.cjs');
const {overlay,checkConfig}=require('../examples/teach/sheet-harness.cjs');
const id='43d70000-0022-4d4c-bb4d-000000000001',other='43d70000-0022-4d4c-bb4d-000000000002';
const status=(state='offered',ref=id)=>({status:state,offerId:ref,written:0,held:0});
const version='0.3.0-rc.2';
const stream=[
  {type:'session'},
  {type:'tool_call',callId:'s',tool:toolPrefix+'status',input:{}},
  {type:'tool_result',callId:'s',status:'completed'},
  {type:'tool_call',callId:'a',tool:toolPrefix+'arm',input:{offerId:id}},
  {type:'tool_result',callId:'a',status:'completed'},
  {type:'final',text:'ARMED'}
];
function make(){
  return {
    live:status(),arms:0,cancels:0,
    status(){return this.live},
    arm(ref,deadline){
      assert.equal(ref,this.live.offerId);assert.equal(this.live.status,'offered');
      assert(deadline>Date.now());this.arms++;
      return this.live=status('armed');
    },
    cancel(ref){
      if(this.live.offerId!==ref)throw Error('not current');
      this.cancels++;return this.live=status('canceled',null);
    }
  };
}
async function request(socket,accept){
  const b=remote(socket);
  accept(stream[0]);accept(stream[1]);assert.deepEqual(await b.status(),status());
  accept(stream[2]);accept(stream[3]);assert.deepEqual(await b.status(),status());
  assert.deepEqual(await b.arm(id),status('armed'));
  accept(stream[4]);
}

test('control intent is inert until the process ends and its independent receipts agree',async()=>{
  const h=make();let path;
  const out=await handoff(h,id,async(socket,accept)=>{
    path=socket;await request(socket,accept);
    assert.equal(h.arms,0);
    accept(stream[5]);assert.deepEqual(h.status(),status());
    return {version,ignored:'sensitive fake cell'};
  });
  assert.deepEqual(out,{calls:['status','arm'],events:['status','status','arm'],version});
  assert(!fs.existsSync(path));
  assert.deepEqual(h.status(),status('armed'));assert.equal(h.arms,1);
});

test('failure after the provisional arm, missing final and wrong reply each revoke once',async()=>{
  for(const finish of [()=>{throw Error()},a=>a({...stream[5],text:'STOP'}),()=>{},a=>{a(stream[5]);a(stream[4])}]){
    const h=make();
    await assert.rejects(handoff(h,id,async(socket,accept)=>{
      await request(socket,accept);finish(accept);return {version};
    }));
    assert.equal(h.arms,0);assert.equal(h.cancels,1);
    assert.deepEqual(h.status(),status('canceled',null));
  }
});

test('stale process cannot arm or revoke a replacement offer',async()=>{
  const h=make();
  await assert.rejects(handoff(h,id,async(socket,accept)=>{
    await request(socket,accept);h.live=status('offered',other);accept(stream[5]);return {version};
  }));
  assert.deepEqual(h.status(),status('offered',other));assert.equal(h.arms+h.cancels,0);
});

test('text alone, a forged event stream and extra bridge access cannot activate the draft',async()=>{
  for(const action of [async()=>{},async(s,a)=>stream.forEach(a),async(s,a)=>{
    await request(s,a);await remote(s).status();a(stream[5]);
  }]){
    const h=make();
    await assert.rejects(handoff(h,id,async(s,a)=>{await action(s,a);return {version}}));
    assert.equal(h.arms,0);assert.equal(h.cancels,1);
  }
});

test('unexpected tools, argument keys, errors and reordered calls fail closed',()=>{
  for(const [i,value] of [[1,{tool:'read_image'}],[1,{input:{label:'cell'}}],[2,{error:'failed'}],
    [2,{status:'error'}],[3,{input:{offerId:other}}],[3,{callId:'s'}],[4,{callId:'s'}],
    [4,{isError:true}],[5,{text:'ARMED. '}]]) {
    const t=trace(id);
    assert.throws(()=>stream.forEach((x,j)=>t.accept(j===i?{...x,...value}:x)));
    assert.throws(()=>t.finish());
  }
});

test('late completion is ignored even if the runner does not listen for abort',{timeout:4000},async()=>{
  const h=make();
  let resolve,path,signal;
  const late=new Promise(r=>{resolve=r});
  await assert.rejects(handoff(h,id,async(s,a,abort)=>{
    path=s;signal=abort;await request(s,a);a(stream[5]);return late;
  },{timeout:350}),{code:'OWNER_OR_TIMEOUT'});
  assert(signal.aborted);assert(!fs.existsSync(path));resolve({version});
  await new Promise(r=>setImmediate(r));
  assert.equal(h.arms,0);assert.equal(h.cancels,1);
});

test('unresponsive host status and cleanup have bounded waits',{timeout:3000},async()=>{
  const h=make();const never=()=>new Promise(()=>{});
  h.status=never;h.cancel=never;
  await assert.rejects(handoff(h,id,never,{timeout:80}),{code:'OWNER_OR_TIMEOUT'});
});

test('no partial, malformed or accessor-based host receipts are accepted',async()=>{
  const h=make();let called=0;
  h.status=()=>({...status(),get written(){called++;return 0}});
  await assert.rejects(handoff(h,id,()=>{throw Error('unexpected')}));
  assert.equal(called,0);assert.equal(h.arms,0);
  const second=make();second.arm=()=>({status:'armed',offerId:id});
  await assert.rejects(handoff(second,id,async(s,a)=>{await request(s,a);a(stream[5]);return {version}}));
  assert.equal(second.cancels,1);
});

test('config check requires isolation and rejects added clients and tools',()=>{
  const patch=overlay('/tmp/placeholder','/tmp/rl-sheet-000000/control.sock');
  const config=patch.replace('- insert:\n    - id: reflex-sheet','- id: reflex-sheet');
  checkConfig(config);
  for(const s of [config.replace('tool-fs\n  disabled: true','tool-fs\n  disabled: false'),
    config.replace('model: deepseek-flash','model: another'),
    config+'- id: tool-new\n  disabled: false\n',config+'- id: other\n  name: dsh-mcp-client\n'])
    assert.throws(()=>checkConfig(s));
});
