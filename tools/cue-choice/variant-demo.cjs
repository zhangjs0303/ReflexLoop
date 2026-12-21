'use strict';
// Offline integration fixture. The condition-specific decoder below stands
// in for a teacher. The general router doesn't import it or know the cost,
// scene schedule, button vocabulary, expected answer or accepted action.
const {chromium}=require('playwright');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {createCuePageRouter}=require('./page.cjs');
const {createMacRegionTargets}=require('./regions.cjs');
const {proposeRectangles}=require('./rectangles.cjs');
const {rgbPlane}=require('./sdk.cjs');

function install(){
  const canvas=document.querySelector('canvas'),ctx=canvas.getContext('2d',{alpha:false});
  window.epoch=0;
  let words=null;
  window.cue=at=>{
    window.epoch++;words=null;
    window.taps=[];window.selected=null;
    drawDetailDemo(ctx,at);
  };
  function draw(){
    ctx.fillStyle='#101213';ctx.fillRect(0,0,960,540);
    ctx.font='bold 60px Arial';ctx.textAlign='center';ctx.textBaseline='middle';
    words.forEach((word,i)=>{
      const y=40+i*166;
      ctx.fillStyle=word===window.selected?'#c3ff3f':'#f3f3ef';
      ctx.fillRect(96,y,768,128);
      ctx.fillStyle='#111';ctx.fillText(word,480,y+64);
    });
  }
  window.list=items=>{window.epoch++;words=items;draw();};
  for(const type of ['mousedown','mouseup','click'])canvas.addEventListener(type,e=>{
    const x=e.clientX,y=e.clientY;
    window.taps.push({type,x,y,trusted:e.isTrusted});
    if(type!=='click'||!e.isTrusted||!words||window.selected!==null||x<96||x>=864)return;
    const row=Math.floor((y-40)/166);
    if(row<0||row>=3||y-40-166*row>=128)return;
    window.selected=words[row];window.epoch++;draw();
  });
}
const grant=()=>[40,206,372].map(y=>({x:96,y,width:768,height:128}));
// This decoder is deliberately specific to the synthetic scene. It cannot
// read the turn index, list order or answer, and cannot nominate a point.
function standIn({cue}){
  const {pixels,width}=rgbPlane(cue);
  const lit=(x,y)=>pixels[(y*width+x)*3]>120;
  return {op:'select',text:lit(249,156)?'LAPS':lit(753,324)?'TICKETS':'REPLAY'};
}
async function run(){
  const b=await chromium.launch({headless:true,args:['--disable-gpu','--disable-background-networking']});
  let reader,pilot;
  try{
    const page=await b.newPage({offline:true,serviceWorkers:'block',acceptDownloads:false,
      viewport:{width:960,height:540},deviceScaleFactor:1});
    let requests=0;
    await page.route('**/*',r=>{requests++;return r.abort();});
    await page.setContent('<style>body{margin:0}canvas{display:block}</style><canvas width="960" height="540"></canvas>');
    await page.addScriptTag({content:fs.readFileSync(require.resolve('../replay/detail-demo.cjs'),'utf8')});
    await page.evaluate(install);
    const pictures=[],steps=[];
    const shot=()=>page.screenshot({type:'png',scale:'css',caret:'initial'});
    const remember=png=>{
      const str=png.toString('base64'),i=pictures.indexOf(str);
      if(i>=0)return i;
      pictures.push(str);return pictures.length-1;
    };
    let round,decisions=0,checks=0;
    reader=createMacRegionTargets({ttlMs:60000,regions(frame){
      // Compare the geometric observation with an independent uniform
      // surface grant. Neither supplies a label or a correct row.
      const boxes=proposeRectangles(frame.png);
      assert.deepEqual(boxes,grant());
      return boxes;
    }});
    pilot=createCuePageRouter({
      page,context:'offline-preview',authority:()=> 'synthetic-canvas',reversibleSurface:true,
      variantRecall:'label-or-slot',readTargets:reader,
      epoch:()=>page.evaluate(()=>window.epoch),
      async awaitChoice(){
        await page.evaluate(words=>window.list(words),round.order);
        round.before=remember(await shot());
      },
      decide(view){decisions++;return standIn(view);},
      permit({action}){
        round.granted=grant().some(r=>action.x===r.x+r.width/2&&action.y===r.y+r.height/2);
        return round.granted;
      },
      async checkOutcome({cue,before,after,action,target}){
        checks++;
        const receipt=await page.evaluate(()=>({taps:window.taps,selected:window.selected}));
        const x=480,y=104+166*round.order.indexOf(round.expected);
        assert.deepEqual(receipt.taps,['mousedown','mouseup','click'].map(type=>({x,y,type,trusted:true})));
        assert.equal(receipt.selected,round.expected);
        assert.equal(target.text,round.expected);
        assert.deepEqual(action,{op:'click',x,y});
        assert.equal(remember(cue),round.cue);assert.equal(remember(before),round.before);
        assert.ok(after.equals(await shot()));
        Object.assign(round,{after:remember(after),target:target.text,x,y,accepted:true,taps:receipt.taps});
        return true;
      }
    });
    const a=['REPLAY','TICKETS','LAPS'],flip=['TICKETS','LAPS','REPLAY'],fresh=['LAPS','REPLAY','TICKETS'];
    const source={free:[4600,'REPLAY'],paid:[22600,'TICKETS'],dialog:[28600,'LAPS']};
    const schedule=[
      ['free',a,'learn'],['paid',a,'learn'],['free',a,'shadow'],['paid',a,'shadow'],
      ['free',a,'shadow'],['paid',a,'shadow'],['free',flip,'disambiguate'],['paid',flip,'disambiguate'],
      ['free',fresh,'local'],['paid',fresh,'local'],['dialog',fresh,'learn'],['paid',a,'local']
    ];
    for(const [scene,order,mode] of schedule){
      const [at,expected]=source[scene];
      await page.evaluate(at=>window.cue(at),at);
      round={cue:remember(await shot()),expected,order};
      const n=decisions;
      const r=await pilot.run({scope:'post-race',allowLocal:true,timeoutMs:30000,
        goal:'Preview REPLAY for zero tickets, TICKETS for a positive cost, LAPS after a confirmation dialog.'});
      assert.equal(r.status,'selected',JSON.stringify({step:steps.length+1,result:r,reader:reader.stats()}));
      assert.equal(r.variantMode,mode);
      assert.equal(decisions-n,Number(mode!=='local'));
      assert.equal(r.dispatched,true);
      assert.equal(r.grounding.reads,2);
      const {cue,before,after,target,x,y,granted,accepted,taps}=round;
      steps.push({cue,before,after,route:r.route,mode,target,x,y,moved:r.moveConfirmed,granted,accepted,dispatched:r.dispatched,taps});
    }
    assert.equal(decisions,9);assert.equal(checks,12);assert.equal(requests,0);
    assert.equal(steps[8].before,steps[9].before);
    assert.notEqual(steps[8].y,steps[9].y);
    // Each chosen label occupies a location never used by that label
    // during its teacher or shadow turns.
    for(const step of steps.slice(8,10))
      assert.ok(!steps.slice(0,8).some(old=>old.target===step.target&&old.y===step.y));
    const {scans,reused}=reader.stats();
    return {pictures,steps,scans,reused};
  }finally{try{pilot?.close();await reader?.close();}finally{await b.close();}}
}
if(require.main===module){
  if(process.argv.length!==3)throw Error('Usage: node variant-demo.cjs NEW_FILE.json');
  run().then(result=>{
    fs.writeFileSync(process.argv[2],JSON.stringify(result)+'\n',{mode:0o600,flag:'wx'});
    const {steps,scans,reused}=result;
    console.log({routes:steps.map(s=>s.mode),scans,reused,verified:steps.filter(s=>s.accepted).length});
  }).catch(error=>{console.error(error.message.slice(0,1100));process.exitCode=1;});
}
module.exports={run};
