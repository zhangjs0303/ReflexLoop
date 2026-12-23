'use strict';
// Reproducible offline integration fixture. A script reads an illuminated
// square from pixels. It cannot see the hint, desired state, or host data.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {createHash}=require('node:crypto');
const {createPixelPage,rgbPlane}=require('./sdk.cjs');
const {createMacOCRWorker}=require('./macos/ocr-worker.cjs');
const {createSwitchPilot}=require('./switch-pilot.cjs');
async function openPanel(){
  const {chromium}=require('playwright');
  const browser=await chromium.launch({headless:true,args:['--disable-gpu','--disable-background-networking']});
  try{
    const page=await browser.newPage({offline:true,serviceWorkers:'block',viewport:{width:900,height:570},deviceScaleFactor:1});
    await page.route('**/*',r=>r.abort());
    await page.setContent('<!doctype html><style>body{margin:0}canvas{display:block}</style><canvas width="900" height="570"></canvas>');
    const owner=await page.evaluateHandle(()=>{
      const view=document.querySelector('canvas'),g=view.getContext('2d',{alpha:false});
      const panels={
        A:['BASS','LEAD','TONE','WAVE'].map((text,i)=>({text,x:64,y:116+108*i,width:52,height:52,on:false})),
        B:['SOLO','ECHO','MUTE'].map((text,i)=>({text,x:611,y:153+132*i,width:52,height:52,on:i===0})),
        C:['CYAN','GOLD','PINK','LIME'].map((text,i)=>({text,x:91+i*222,y:224,width:52,height:52,on:i===2}))
      };
      let surface='A',rows=panels.A;
      let version=1,popup=false;const clicks=[];
      const box=(x,y,w,h,color,r=0)=>{
        g.fillStyle=color;g.beginPath();g.roundRect(x,y,w,h,r);g.fill();
      };
      function draw(){
        if(surface!=='A'){
          const grid=surface==='C';
          box(0,0,900,570,grid?'#18181a':'#e1e6ef');
          g.fillStyle=grid?'#f6f6f2':'#141517';g.textBaseline='middle';g.textAlign='left';
          g.font='bold 30px Arial';g.fillText(grid?'COLOUR     /     PREVIEW':'AUDIO     /     MONITOR',52,60);
          for(const [i,r] of rows.entries()){
            const {x,y,on,text}=r,cy=y+26;
            if(grid){
              box(x-76,129,204,301,'#29292e');
              box(x-76,129,204,12,['#55ddee','#f4c94d','#ff8abb','#c9fd45'][i]);
            }else box(178,cy-51,544,101,'#ffffff',12);
            g.font='bold 42px Arial';g.fillStyle=grid?'#fafafa':'#15191a';g.textAlign=grid?'center':'right';
            g.fillText(text,grid?x+26:x-37,grid?cy+92:cy);
            box(x,y,52,52,['#2a2934','#242922','#232038','#392f24'][i],grid?26:3);
            box(x+15,y+15,22,22,on?'#baff41':'#787878',3);
          }
          g.textAlign='left';
          if(popup)box(846,36,20,20,'#ff87ae');
          return;
        }
        box(0,0,900,570,'#f6f6f2');
        box(0,0,900,72,'#151713');
        g.textBaseline='middle';g.font='bold 24px Arial';g.fillStyle='#f6f6f2';
        g.fillText('MIXER     /     CHANNELS',56,39);
        for(const [i,row] of rows.entries()){
          const {x,y,width,height,text,on}=row;
          const cy=y+height/2;
          g.font='bold 44px Arial';g.fillStyle='#151713';g.fillText(text,139,cy);
          box(x,y,width,height,['#182934','#27351a','#232145','#391629'][i],9);
          box(x+15,y+15,22,22,on?'#baff41':'#787878',3);
          box(338,cy-13,496,26,'#333531',9);
          box(343,cy-8,110+67*i,16,'#ff87ae',4);
          box(442+67*i,cy-19,16,38,'#1b1c19',2);
          box(56,cy+52,790,1,'#cbccc5');
        }
        if(popup)box(855,15,20,20,'#ff87ae');
      }
      draw();
      view.onclick=e=>{
        if(!e.isTrusted||e.button!==0)return;
        const x=e.clientX,y=e.clientY;
        const row=rows.find(r=>Math.abs(x-r.x-26)<15&&Math.abs(y-r.y-26)<15);
        clicks.push({x,y,text:row?.text||null,trusted:e.isTrusted});
        if(row){row.on=!row.on;version++;draw();}
      };
      return {read:()=>({rows,clicks,version}),interrupt(){popup=true;draw();version++;},
        present(id){if(!Object.hasOwn(panels,id))throw Error('invalid-panel');
          surface=id;rows=panels[id];popup=false;draw();version++;}};
    });
    return {page,read:()=>owner.evaluate(o=>o.read()),interrupt:()=>owner.evaluate(o=>o.interrupt()),
      present:id=>owner.evaluate((o,key)=>o.present(key),id),close:()=>browser.close()};
  }catch(e){await browser.close();throw e;}
}
async function record({transfer=false,watch=false}={}){
  if(watch)transfer=true;
  const app=await openPanel(),worker=createMacOCRWorker();
  const host=createPixelPage({page:app.page,context:'offline-mixer',reversibleSurface:true,
    authority:()=> 'fixture',authorize:async()=>String((await app.read()).version)});
  let calls=0,scans=0,grants=0,surface='A',visit=0;
  async function present(id){await app.present(id);surface=id;visit++;}
  const pilot=createSwitchPilot({host,pairedMarks:true,
    ...(watch?{watchVisit:()=>visit}:transfer?{surfaceKey:()=>surface}:{}),
    recognize:(png,opts)=>{scans++;return worker(png,opts);},
    async permit({inventory,operation,action}){
      grants++;
      const {rows}=await app.read();
      // The independent owner checks every permitted area. No goal,
      // expected answer or desired state is used to approve a location.
      const valid=inventory?.length===rows.length&&rows.every((r,i)=>
        ['x','y','width','height','text'].every(k=>r[k]===inventory[i][k]));
      const allowed=valid&&(!action||rows.some(r=>action.x===r.x+26&&action.y===r.y+26));
      return {allowed,verifiedMarks:valid,uniformPolarity:true,...(operation?{allowObservation:true}:{}),
        ...(transfer?{sameMarkFamily:true}:{})};
    },
    async readState({png,text},{signal,guard}){
      calls++;guard();
      const scan=await worker(png,{signal});guard();
      // Fixture-only teacher. Check for lime ink at the height of the
      // requested word without seeing any of the router's coordinates.
      const labels=scan.lines.filter(r=>r.text.split(/\s+/u).at(-1)===text);
      if(labels.length!==1)return {op:'stop'};
      const {width,pixels}=rgbPlane(png),label=labels[0];
      const y=label.y+(label.height>>1);
      let n=0;
      for(let x=0;x<width;x++){
        const pos=3*(y*width+x);
        if(pixels[pos+1]-pixels[pos+2]>100)n++;
      }
      return {op:'observed',text,on:n>=8};
    }});
  const steps=[],pictures=[];
  async function capture(){
    const frame=(await app.page.screenshot({type:'png',scale:'css'})).toString('base64');
    let index=pictures.indexOf(frame);
    if(index===-1)index=pictures.push(frame)-1;
    return index;
  }
  async function request(text,on,route,status){
    const before=await app.read(),prev=calls,old=scans,g=grants,index=await capture();
    const result=await pilot.run({text,on,allowLocal:true});
    const after=await app.read(),events=after.clicks.slice(before.clicks.length);
    assert.equal(result.status,status,JSON.stringify(result));assert.equal(result.route,route);
    assert.equal(events.length,status==='changed'?1:0);
    assert.equal(result.dispatched,events.length===1);
    if(events.length)assert.ok(events[0].trusted&&events[0].text===text);
    assert.deepEqual(after.rows,before.rows.map(r=>status==='changed'&&r.text===text?{...r,on}:r));
    if(status!=='handoff')assert.equal(after.rows.find(r=>r.text===text).on,on);
    if(route==='local')assert.equal(calls,prev);
    const final=await capture();
    assert.equal(index!==final,status==='changed');
    const [a,b]=[index,final].map(i=>rgbPlane(Buffer.from(pictures[i],'base64')).pixels);
    let pixels=0;
    for(let i=0;i<a.length;i+=3)if(a[i]!==b[i]||a[i+1]!==b[i+1]||a[i+2]!==b[i+2])pixels++;
    steps.push({text,on,route,status,stage:result.stage,reason:result.reason,before:index,after:final,grants:grants-g,pixels,
      ...(transfer?{surface,binding:result.binding}:{}),
      ...(watch?{watch:result.watch,elapsedMs:result.elapsedMs}:{}),
      teacherReads:calls-prev,locatorScans:scans-old,click:events[0]??null});
  }
  try{
    await request('BASS',true,'agent','changed');
    await request('BASS',false,'agent','changed');
    await request('LEAD',true,'agent','changed');
    if(transfer){
      await present('B');
      await request('MUTE',true,'local','changed');
      await request('SOLO',true,'local','already');
      await present('C');
      await request('PINK',false,'local','changed');
      await request('GOLD',true,'local','changed');
      await present('B');
      await request('ECHO',true,'local','changed');
      await present('A');
      await request('LEAD',false,'local','changed');
      await present('C');
      await app.interrupt();
      await request('GOLD',false,'none','handoff');
      assert.equal(calls,6);
      return {source:watch?'offline-watched-surfaces':'offline-three-surfaces',teacher:'scripted-pixel-reader',steps,pictures};
    }
    await request('TONE',true,'local','changed');
    await request('TONE',true,'local','already');
    await request('WAVE',true,'local','changed');
    await request('LEAD',false,'local','changed');
    await app.interrupt();
    await request('WAVE',false,'none','handoff');
    return {source:'offline-canvas',teacher:'scripted-pixel-reader',steps,pictures};
  }finally{pilot.close();host.close();await worker.close();await app.close();}
}
function render(trace){
  const file=trace.source==='offline-watched-surfaces'?'watch-demo.template.html':trace.source==='offline-three-surfaces'?'transfer.template.html':'marked-demo.template.html';
  const src=fs.readFileSync(path.join(__dirname,'templates',file),'utf8').replace(/\r\n/g,'\n');
  const html=src.replace('__TRACE__',()=>JSON.stringify(trace).replace(/</g,'\\u003c'));
  const digest=createHash('sha256').update(html.split('<script>')[1].split('</script>')[0]).digest('base64');
  return html.replace('__HASH__',digest);
}
if(require.main===module){
  const args=process.argv.slice(2),transfer=args[0]==='--transfer',watch=args[0]==='--watch';
  if(transfer||watch)args.shift();
  const [dest]=args;
  if(args.length>1||dest&&fs.existsSync(dest))throw Error('Usage: node marked-demo.cjs [--transfer|--watch] [NEW.html]');
  record({transfer,watch}).then(trace=>{
    if(dest)fs.writeFileSync(dest,render(trace),{flag:'wx',mode:0o600});
    console.log(JSON.stringify({...trace,pictures:undefined},null,2));
  }).catch(e=>{console.error(e);process.exitCode=1;});
}
module.exports={openPanel,record,render};
