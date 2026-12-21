'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const {createPixelPage,rgbPlane}=require('../sdk.cjs');
const {createSwitchPilot,createHarnessSwitchPilot}=require('../switch-pilot.cjs');
const {openSwitches}=require('./switch-fixture.cjs');
const {createMacOCRWorker}=require('../macos/ocr-worker.cjs');
const raw=fs.readFileSync(path.join(__dirname,'../samples/switch-demo.html'),'utf8');
const {steps,pictures}=JSON.parse(raw.split('const {steps,pictures}=')[1].split(';\n')[0]);
const png=i=>Buffer.from(pictures[i],'base64');
const names=['背景音乐','角色语音','战斗振动'];
const scan=()=>({width:820,height:540,lines:names.map((text,i)=>({
  text,x:66,y:76+160*i,width:228,height:70,confidence:1}))});
const approval=({operation})=>({allowed:true,uniformPolarity:true,
  ...(operation==='observe'?{allowObservation:true}:{})});

function setup(t,opts={}){
  const state={png:png(steps[0].before),version:1,taps:[],calls:[],grants:[],account:'one'};
  const main={},page=new EventEmitter();
  page.mainFrame=()=>main;page.isClosed=()=>false;page.viewportSize=()=>({width:820,height:540});
  page.screenshot=async()=>Buffer.from(state.png);
  page.mouse={async click(x,y){
    state.taps.push([x,y]);state.version++;
    state.png=state.effect??png(steps[0].after);
  }};
  const host=createPixelPage({page,context:'local-synthetic',authority:()=>state.account,
    reversibleSurface:true,authorize:async()=>String(state.version)});
  const config={
    host,recognize:opts.recognize??scan,
    permit(grant){
      state.grants.push(grant);
      return state.permit?state.permit(grant):approval(grant);
    }
  };
  const pilot=opts.harness?createHarnessSwitchPilot({...config,allowScreenshots:true}):
    createSwitchPilot({...config,readState:async(view,options)=>{
      assert.deepEqual(Object.keys(view).sort(),['png','text']);
      assert.deepEqual(Object.keys(options).sort(),['guard','signal']);
      options.guard();
      state.calls.push(view);
      if(state.reply)return state.reply(view);
      return {op:'observed',text:view.text,on:state.taps.length===1};
    }});
  t.after(()=>{pilot.close();host.close();});
  const run=(on,index=0)=>pilot.run({text:names[index],on,allowLocal:true});
  return {run,state,pilot};
}
test('cold already needs two current reads and makes no learning or click',async t=>{
  const {run,state,pilot}=setup(t);
  const a=await run(false);
  assert.deepEqual([a.route,a.status,a.stage,a.dispatched],['agent','already','cold',false]);
  assert.deepEqual(state.grants.map(g=>g.operation??'intent'),['observe','intent','intent','observe']);
  assert.equal(state.calls.length,2);assert.equal(state.taps.length,0);
  assert.equal(pilot.counts().reviews,1);
  assert.ok(state.calls[0].png.equals(state.calls[1].png));
  assert.notEqual(state.calls[0].png,state.calls[1].png);
});
test('read-only operation needs a separate image grant, including the second observation',async t=>{
  const {run,state}=setup(t);
  state.permit=()=>({allowed:true,uniformPolarity:true});
  assert.equal((await run(true)).reason,'state-observation-not-permitted');
  assert.equal(state.calls.length,0);assert.equal(state.taps.length,0);
  state.permit=grant=>state.calls.length&&grant.operation==='observe'?false:approval(grant);
  const result=await run(true);
  assert.equal(result.status,'inspect');
  assert.equal(state.calls.length,1);
  assert.equal(state.taps.length,1);
  assert.equal((await run(true)).reason,'needs-reset');
});
test('unknown or ambiguous geometry fails before any model call',async t=>{
  const {state,run}=setup(t,{recognize:()=>{
    const result=scan();result.lines[1].confidence=.5;return result;
  }});
  assert.equal((await run(true)).reason,'weak-switch-ocr');
  assert.equal(state.calls.length,0);assert.equal(state.taps.length,0);
});
for(const issue of ['stop','wrong-label','extra-action','changed-png','stale','getter','unreadable']){
  test('read-state adapter refuses '+issue+' without mouse input',async t=>{
    const {state,run}=setup(t);
    let exposed=false;
    state.reply=({png,text})=>{
      const result={op:'observed',text,on:false};
      switch(issue){
        case 'stop':return {op:'stop'};
        case 'wrong-label':return {...result,text:names[2]};
        case 'extra-action':return {...result,x:685};
        case 'changed-png':png.fill(0);break;
        case 'stale':state.version++;break;
        case 'getter':return {...result,get on(){exposed=true;return true;}};
        case 'unreadable':return {...result,on:null};
      }
      return result;
    };
    const r=await run(true);
    assert.equal(r.status,'handoff',JSON.stringify(r));
    assert.deepEqual(state.taps,[]);assert.equal(exposed,false);
  });
}
test('a second answer that contradicts the first fails the no-op and does not promote a pattern',async t=>{
  const {state,run}=setup(t);
  state.reply=({text})=>({op:'observed',text,on:state.calls.length===2});
  const out=await run(false);
  assert.deepEqual([out.status,out.stage,out.reason],['handoff','cold','switch-review-failed']);
  assert.equal(state.taps.length,0);
});
test('an unrelated row change prevents even the post-click state request',async t=>{
  const {state,run}=setup(t);
  state.effect=png(steps[2].after);
  const out=await run(true);
  assert.equal(out.status,'inspect');
  assert.equal(state.calls.length,1);assert.equal(state.taps.length,1);
});
test('inspection of the same post-click state blocks all retries',async t=>{
  const {state,run}=setup(t);
  state.reply=({text})=>({op:'observed',text,on:false});
  const a=await run(true);
  assert.equal(a.status,'inspect');assert.equal(a.reason,'switch-review-failed');
  assert.deepEqual(state.taps,[[685,110]]);
  assert.equal((await run(true)).reason,'needs-reset');
  assert.equal(state.calls.length,2);
});
test('a caller must explicitly choose one teacher protocol and opt in to external screenshots',()=>{
  assert.throws(()=>createSwitchPilot({readState(){},decide(){}}),/invalid-switch-pilot/);
  assert.throws(()=>createHarnessSwitchPilot({}),/screenshots-not-authorized/);
  assert.throws(()=>createHarnessSwitchPilot({allowScreenshots:1}),/screenshots-not-authorized/);
});

// Exercise the production observer and adapter together, replacing BOTH CLI
// entry points before constructing the pilot. Nothing reaches an account.
test('fake CLI sessions keep the two answers, task direction and ground truth separated',async t=>{
  const seen=[],bases=[];
  t.mock.method(cp,'execFileSync',(bin,args,opts)=>{
    assert.equal(path.basename(bin),'dsh');
    if(args[0]==='--version')return '0.0.0-test';
    assert.ok(args.includes('--dump-config'));
    bases.push(path.dirname(opts.cwd));
    return fs.readFileSync(args[3],'utf8');
  });
  t.mock.method(cp,'spawn',(bin,args,opts)=>{
    assert.equal(path.basename(bin),'dsh');
    const out=new EventEmitter();
    out.stdin=new PassThrough();out.stdout=new PassThrough();
    const bytes=fs.readFileSync(path.join(opts.cwd,'screen.png'));
    assert.deepEqual(fs.readdirSync(opts.cwd),['screen.png']);
    out.stdin.on('data',message=>{
      seen.push({prompt:String(message),bytes});
      const answer={op:'observed',text:names[0],on:[false,true,true,true].at(seen.length-1)};
      const events=[{type:'session'},{type:'tool_call',tool:'read_image',callId:'one',input:{path:'screen.png'}},
        {type:'tool_result',status:'completed',callId:'one'},{type:'final',text:JSON.stringify(answer)}];
      for(const e of events)out.stdout.write(JSON.stringify(e)+'\n');
      queueMicrotask(()=>out.emit('close',0));
    });
    return out;
  });
  const {state,run}=setup(t,{harness:true});
  const a=await run(true),b=await run(true);
  assert.deepEqual([a.status,b.status],['changed','already']);
  assert.equal(seen.length,4);
  assert.equal(new Set(bases).size,4);
  assert.ok(bases.every(base=>!fs.existsSync(base)));
  assert.equal(new Set(seen.map(e=>e.prompt)).size,1);
  assert.match(seen[0].prompt,/背景音乐/);
  assert.doesNotMatch(seen[0].prompt,/角色语音|战斗振动|685|110|allowLocal/);
  assert.deepEqual(rgbPlane(seen[0].bytes),rgbPlane(png(steps[0].before)));
  for(const e of seen.slice(1))assert.deepEqual(rgbPlane(e.bytes),rgbPlane(png(steps[0].after)));
  assert.deepEqual(state.taps,[[685,110]]);
});

let chromium;
try{({chromium}=require('playwright'));}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}
test('a cold no-op, reviewed round trip and separate row transfer run on genuine Canvas input',
  {skip:!chromium||process.platform!=='darwin',timeout:90000},async t=>{
    const app=await openSwitches(),ocr=createMacOCRWorker();
    t.after(async()=>{await ocr.close();await app.close();});
    const host=createPixelPage({page:app.page,context:'isolated-panel',reversibleSurface:true,
      authority:()=> 'single-account',authorize:async()=>String(await app.epoch())});
    t.after(host.close);
    let calls=0,observations=0,checks=0;
    const pilot=createSwitchPilot({host,recognize:ocr,
      async permit(grant){
        const rows=await app.read();
        // Only the number and extent of the controls authorize a panel.
        assert.deepEqual(grant.inventory.map(({x,y,width,height})=>[x,y,width,height]),
          rows.map(({x,y,width,height})=>[x,y,width,height]));
        if(grant.operation==='observe')observations++;else checks++;
        return approval(grant);
      },
      // The scripted observer is an oracle in this wiring test. Its counts
      // cannot be used as a timing or accuracy result for an actual model.
      async readState(view){
        calls++;
        assert.deepEqual(Object.keys(view).sort(),['png','text']);
        const row=(await app.read()).find(item=>item.text===view.text);
        return {op:'observed',text:row.text,on:row.on};
      }
    });
    t.after(pilot.close);
    const [a,b,c]=names;
    await app.layout(names.map(text=>({text,on:false})));
    const run=async(text,on,status,route,stage,n)=>{
      const start=calls;
      const result=await pilot.run({text,on,allowLocal:true});
      assert.deepEqual([result.status,result.route,result.stage,calls-start],
        [status,route,stage,n],JSON.stringify(result));
      assert.equal((await app.read()).find(r=>r.text===text).on,on);
    };
    await run(a,false,'already','agent','cold',2);
    await run(a,true,'changed','agent','observed',2);
    await run(a,false,'changed','agent','shadow',2);
    await run(b,true,'changed','agent','active',2);
    await run(b,true,'already','local','active',0);
    await run(c,true,'changed','local','active',0);
    await app.layout([c,'消息提醒',a,b].map(text=>({text,on:true})));
    await run('消息提醒',false,'changed','local','active',0);
    assert.deepEqual([calls,observations,checks],[8,8,14]);
    assert.deepEqual((await app.events()).map(e=>[e.text,e.trusted]),[a,a,b,c,'消息提醒'].map(text=>[text,true]));
    const after=await app.page.screenshot({type:'png',scale:'css'});
    const inspection=await require('../inspect.cjs').render(after,await ocr(after),true);
    assert.deepEqual(inspection.summary,{lines:4,rectangles:4,low:0,matched:true,switches:4});
    assert.equal(inspection.html.match(/滑块在左/g).length,1);
    assert.equal(inspection.html.match(/滑块在右/g).length,3);
    assert.match(inspection.html,/id="shape" checked/);
    assert.doesNotMatch(inspection.html,/<script|__[A-Z]+__/);
  });
test('the saved one-frame report uses a genuine switch transition with no mouse or scripts',()=>{
  const html=fs.readFileSync(path.join(__dirname,'../samples/switch-one.html'),'utf8');
  assert.equal(html.match(/滑块在左/g).length,1);
  assert.equal(html.match(/滑块在右/g).length,3);
  assert.doesNotMatch(html,/<script|__[A-Z]+__/);
  const shot=Buffer.from(html.match(/data:image\/png;base64,([A-Za-z0-9+/=]+)/)[1],'base64');
  assert.deepEqual(rgbPlane(shot),rgbPlane(png(steps[6].after)));
});
