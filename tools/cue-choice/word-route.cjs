'use strict';
// One offline wiring regression. No language model, application credentials
// or desktop events. A cue is transcribed independently by Apple Vision.
const fs=require('node:fs'),path=require('node:path');
const {createHash}=require('node:crypto');
const assert=require('node:assert/strict');
const {createMacOCRWorker}=require('./macos/ocr-worker.cjs');
const {createMacRegionTargets}=require('./regions.cjs');
const {createCuePageRouter}=require('./page.cjs');
const {pairTargetTeacher}=require('./teacher.cjs');
const {rgbPlane,encodePlane}=require('./sdk.cjs');
// An opaque strip with no pointer events, controls, text or application
// state. Its paint clock runs independently of screenshots and decisions.
async function decorate(page){
  const area={x:14,y:14,width:76,height:24};
  await page.evaluate(({x,y,width,height})=>{
    const stripe=document.createElement('canvas');
    stripe.width=width;stripe.height=height;
    Object.assign(stripe.style,{position:'absolute',top:y+'px',left:x+'px',pointerEvents:'none'});
    document.body.append(stripe);
    const g=stripe.getContext('2d',{alpha:false});
    let tick=0;
    function draw(){
      g.fillStyle='#252b31';g.fillRect(0,0,width,height);
      g.fillStyle='#bdff40';g.fillRect(tick++%2?54:4,3,18,18);
    }
    draw();window.rev++;setInterval(draw,125);
  },area);
  // Test observer only. No phase is available to the router or teacher.
  const shots=[],capture=page.screenshot.bind(page);
  let calibrating=true;
  page.screenshot=async options=>{
    // A fast headless browser can take all 48 idle samples before the
    // independent timer has shown two cycles. Space out calibration only.
    if(calibrating&&shots.length)await new Promise(resolve=>setTimeout(resolve,24));
    const raw=await capture(options);
    shots.push(Buffer.from(raw));
    return raw;
  };
  return {area,shots,finishCalibration(){calibrating=false;shots.length=0;}};
}
async function record({animated=false}={}){
  const {chromium}=require('playwright');
  const cleanups=[],steps=[],pictures=[];
  function picture(png){
    const clean=encodePlane(rgbPlane(png)).png.toString('base64');
    let index=pictures.indexOf(clean);
    if(index<0)index=pictures.push(clean)-1;
    return index;
  }
  try{
    const w=480,h=480;
    const browser=await chromium.launch({headless:true,args:['--disable-gpu','--disable-background-networking']});
    cleanups.push(()=>browser.close());
    const page=await browser.newPage({offline:true,serviceWorkers:'block',deviceScaleFactor:1,viewport:{width:w,height:h}});
    const requests=[];
    await page.route('**/*',r=>{requests.push(r.request().resourceType());return r.abort();});
    await page.setContent('<!doctype html><style>body{margin:0}canvas{display:block}</style>'+
      '<canvas width="480" height="480"></canvas>');
    await page.evaluate(()=>{
      const canvas=document.querySelector('canvas'),g=canvas.getContext('2d',{alpha:false});
      g.font='bold 48px Arial';
      let list;
      window.rev=0;window.press=[];
      function paint(word,x,y){
        g.fillStyle='black';g.fillText(word,x,y);
      }
      window.cue=word=>{
        window.rev++;list=null;
        g.fillStyle='white';g.fillRect(0,0,480,480);
        paint(word,120,172);
      };
      const row=(i,active)=>{
        g.fillStyle=active?'#8bd5fa':'#efefef';
        g.fillRect(0,80+i*80,480,80);
        paint(list[i],30,136+i*80);
      };
      window.choose=words=>{
        window.rev++;list=words;
        g.fillStyle='#dedede';g.fillRect(0,0,480,80);
        words.forEach((_,i)=>row(i,false));
      };
      canvas.onclick=e=>{
        const i=Math.floor(e.clientY/80)-1;
        if(!list||i<0||i>=list.length)return;
        window.press.push({trusted:e.isTrusted,x:e.clientX,y:e.clientY,text:list[i]});
        window.rev++;row(i,true);
      };
    });
    const diary=animated?await decorate(page):null;
    let grants=0,decisions=0,word,items,observation;
    const worker=createMacOCRWorker();
    const readTargets=createMacRegionTargets({ttlMs:60000,regions(){
      grants++;
      return Array.from({length:5},(_,i)=>({x:0,y:80+80*i,width:w,height:80}));
    }});
    cleanups.push(async()=>{await worker.close();await readTargets.close();});
    // The scripted rule uses only the pixels in the cue half of the image.
    // It sees neither the labels in the reader nor the intended row.
    const decide=pairTargetTeacher({async decide(view){
      decisions++;
      const plane=rgbPlane(view.png);
      const cue=encodePlane({width:w,height:h,pixels:plane.pixels.subarray(0,3*w*h)});
      const scan=await worker(cue.png);
      assert.equal(scan.lines.length,1);
      return {op:'select',text:scan.lines[0].text};
    }});
    const router=createCuePageRouter({
      page,context:'word-preview',reversibleSurface:true,authority:()=> 'offline-canvas',
      ...(diary?{cosmetic:diary.area}:{}),
      epoch:()=>page.evaluate(()=>window.rev),
      awaitChoice:()=>page.evaluate(words=>window.choose(words),items),
      permit:({action})=>action.x===240&&action.y>=80&&action.y<h,
      decide,readTargets,
      async checkOutcome({cue,before,action,after,target}){
        const p=await page.evaluate(()=>window.press.at(-1));
        observation={cue:picture(cue),list:picture(before),result:picture(after),label:target.text,x:p.x,y:p.y};
        return p?.trusted&&p.x===action.x&&p.y===action.y&&p.text===word&&target.text===word&&
          rgbPlane(after).pixels.readUIntBE(3*(p.y*w+10),3)===0x8bd5fa;
      }
    });
    cleanups.push(()=>router.close());
    let calibration;
    if(diary){
      const cycle=await router.calibrate({signal:AbortSignal.timeout(15000)});
      assert.deepEqual(cycle,{phases:2,points:648});
      calibration={...cycle,samples:diary.shots.length};
      diary.finishCalibration();
    }
    const original=['ORANGE','LEMON','MANGO','PEACH','GRAPE'];
    const changed=[...original].reverse();
    async function preview(request,order,goal='Preview the word shown previously.'){
      word=request;items=order;observation=null;
      const start=readTargets.stats(),teacher=decisions,permissions=grants;
      await page.evaluate(s=>window.cue(s),word);
      const run=await router.run({scope:'word',goal,allowLocal:true,timeoutMs:30000});
      assert.equal(run.status,'selected',JSON.stringify(run));
      assert.ok(observation);
      const end=readTargets.stats();
      steps.push({...observation,route:run.route,goal,scans:end.scans-start.scans,
        reused:end.reused-start.reused,checks:grants-permissions,
        calls:decisions-teacher,shadow:run.shadowAccepted===true});
      if(diary){
        // Cue, choice, fresh pin, final recheck, receipt, verification.
        assert.equal(diary.shots.length,6);
        const [,,pin,final,receipt]=diary.shots;
        const phase=png=>rgbPlane(png).pixels.readUIntBE(3*(24*w+26),3)===0xbdff40?'A':'B';
        const change=phase(pin)!==phase(final);
        assert.equal(!rgbPlane(pin).pixels.equals(rgbPlane(final).pixels),change);
        steps.at(-1).animation={pin:picture(pin),final:picture(final),receipt:picture(receipt),
          first:phase(pin),last:phase(final),change};
        diary.shots.length=0;
      }
      return run;
    }
    for(const name of original)await preview(name,original);
    const before=decisions;
    const a=await preview('PEACH',original);
    const b=await preview('LEMON',original);
    const c=await preview('LEMON',changed);
    assert.deepEqual([a.route,b.route,c.route],['local','local','local'],JSON.stringify([a,b,c]));
    assert.equal(decisions,before);
    assert.deepEqual(await page.evaluate(()=>window.press.slice(-3).map(p=>p.y)),[360,200,360]);
    const other=await preview('LEMON',changed,'A new preview task for the visible word.');
    assert.equal(other.route,'agent');
    assert.equal(decisions,before+1);
    const {scans,reused,rechecks}=readTargets.stats();
    assert.deepEqual([scans,reused,rechecks,grants],[5,40,9,18]);
    const extra=await preview('PLUM',['PLUM',...changed.slice(1)]);
    assert.equal(extra.route,'local');
    assert.equal(decisions,before+1);
    assert.deepEqual([readTargets.stats().scans,readTargets.stats().reused,grants],[6,44,20]);
    assert.deepEqual(steps.map(s=>s.route==='local'?'L':'T').join(''),'TTTTLLLLTL');
    assert.deepEqual(steps.map((s,i)=>s.shadow?i+1:0).filter(Boolean),[3,4]);
    assert.equal(await page.evaluate(()=>window.press.length),steps.length);
    assert.equal(steps[5].list,steps[6].list);
    assert.equal(steps[6].cue,steps[7].cue);
    assert.notEqual(steps[6].list,steps[7].list);
    assert.equal(steps[7].list,steps[8].list);
    assert.equal(steps[7].cue,steps[8].cue);
    assert.notEqual(steps[7].goal,steps[8].goal);
    assert.ok(steps.every(s=>s.checks===2&&s.scans+s.reused===5&&s.calls===(s.route==='agent'?1:0)));
    assert.deepEqual(requests,[]);
    if(!diary)return {steps,pictures};
    const motion=router.motion();
    assert.equal(motion.dispatched,steps.length);
    assert.equal(motion.crossPhase,steps.filter(s=>s.animation.change).length);
    return {steps,pictures,calibration,motion};
  }finally{
    for(const close of cleanups.reverse())await close();
  }
}
function render(data){
  const json=JSON.stringify(data).replace(/</g,'\\u003c');
  const template=fs.readFileSync(path.join(__dirname,'templates','word-route.html'),'utf8');
  const html=template.replace('__TRACE__',()=>json);
  const [script]=html.matchAll(/<script>([^]*?)<\/script>/g);
  assert.ok(script);
  const digest=createHash('sha256').update(script[1]).digest('base64');
  return html.replace('__HASH__',digest);
}
if(require.main===module){
  if(process.argv.length!==3)throw Error('Usage: node word-route.cjs NEW_FILE.html');
  if(fs.existsSync(process.argv[2]))throw Error('Output already exists');
  record().then(data=>{
    fs.writeFileSync(process.argv[2],render(data),{flag:'wx',mode:0o600});
    console.log(JSON.stringify(data.steps.map(({label,y,route,scans,reused,checks,calls})=>
      ({label,y,route,scans,reused,checks,calls}))));
  }).catch(e=>{console.error(e.message);process.exitCode=1;});
}
module.exports={record,render};
