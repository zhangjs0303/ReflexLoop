'use strict';
// Keep the synthetic page private. Both selection and feedback are observed
// as screenshots, even when the UI is displaying them in another window.
const {chromium}=require('playwright');
const {PNG}=require('pngjs');
const {isDeepStrictEqual}=require('node:util');
const {setTimeout:sleep}=require('node:timers/promises');
const {performance}=require('node:perf_hooks');
const {make}=require('../visual-transfer/continuous/scene.cjs');
const {frame,pos,extract}=require('../visual-transfer/vision.cjs');

const EMPTY=0x242424,READY=0xdddddd,SELECTED=0xffb343,MOVING=0x555555;
const CLEARED=0xd6ff3e,SETTLED=0x44eecc,FAILED=0xff4985;
const interval=60;
function need(cond,message){if(!cond)throw Error(message)}
function indicator(png){
  const pic=PNG.sync.read(png);
  return pic.data.readUIntBE(4*(40*pic.width+40),3);
}
function validate(action,n){
  need(Array.isArray(action)&&action.length===4,'Expected two cells');
  const copy=Array.from({length:4},(_,i)=>{
    const d=Object.getOwnPropertyDescriptor(action,i);
    need(d&&Number.isInteger(d.value)&&d.value>=1&&d.value<=n,'Invalid cell');
    return d.value;
  });
  const [r,c,y,x]=copy;
  need(Math.abs(y-r)+Math.abs(x-c)===1,'Expected adjacent cells');
  return copy;
}
function preparation(point,{x,y,n,s}){
  if(!Array.isArray(point)||point.length!==2)return null;
  const px=Object.getOwnPropertyDescriptor(point,0)?.value;
  const py=Object.getOwnPropertyDescriptor(point,1)?.value;
  const span=(n-1)*s;
  if(!Number.isInteger(px)||!Number.isInteger(py)||px<x||px>x+span||py<y||py>y+span)return null;
  return [px,py];
}

async function openSurface({variant,seed,present}){
  need(typeof present==='function','Missing screenshot receiver');
  const html=make(variant,seed);
  // In a fresh headless renderer the 2D context can be lost before the
  // first paint. Waiting on that white error page does not restore it.
  // Use a software compositor for this private practice canvas only.
  const browser=await chromium.launch({headless:true,timeout:15000,args:[
    '--disable-gpu','--disable-gpu-compositing','--disable-accelerated-2d-canvas'
  ]});
  let page,closing,interrupt,latest;
  let pointer=[0,0];
  async function close(){
    if(!closing){
      latest=null;
      closing=browser.close().catch(()=>{});
      interrupt?.(Error('Surface closed'));
    }
    await closing;
  }
  try{
    const context=await browser.newContext({
      viewport:{width:1000,height:850},deviceScaleFactor:1,offline:true,
      serviceWorkers:'block',acceptDownloads:false
    });
    await context.route('**/*',r=>r.abort());
    await context.routeWebSocket('**/*',socket=>socket.close());
    page=await context.newPage();
    await page.setContent(html,{timeout:10000});
    // Loading the document can complete before the compositor has presented
    // the canvas. Wait through a paint without inspecting any game state.
    const painted=await page.waitForFunction(()=>new Promise(done=>
      requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)))
    ),null,{timeout:5000});
    await painted.dispose();
    context.on('page',()=>void close());
    page.on('framenavigated',()=>void close());
    page.on('close',()=>void close());
    browser.on('disconnected',()=>void close());
  }catch(e){await close();throw e}

  function open(){need(!closing&&!page.isClosed(),'Surface closed')}
  async function exclusive(operation,limit){
    open();need(!interrupt,'Surface busy');
    const stopped=new Promise((_,reject)=>{interrupt=reject});
    const timer=setTimeout(()=>{
      interrupt(Error('Surface timed out'));
      void close();
    },limit);
    try{return await Promise.race([stopped,operation()])}
    finally{clearTimeout(timer);interrupt=null}
  }
  function shot(){
    open();
    return page.screenshot({type:'png',timeout:5000});
  }
  function observe(){
    return exclusive(async()=>{
      latest=null;
      const png=await shot(),view=frame(png);
      need([READY,SETTLED,FAILED].includes(view.lamp)&&!view.colors.includes(EMPTY),'Unsettled frame');
      await present(Buffer.from(png));
      open();
      const observation={png:Buffer.from(png),view:structuredClone(view)};
      latest={observation,png,view};
      return observation;
    },10000);
  }

  // Never block observation of a removal on a delayed UI redraw. Deliver
  // important transitions in order and drop redundant intermediate frames
  // under backpressure. The receiver gets copies only.
  function stream(){
    let count=0,tail=Promise.resolve(),failed=false;
    return {
      send(png,critical=true){
        if(failed||closing||(!critical&&count))return;
        count++;
        tail=tail.then(async()=>{
          if(!failed&&!closing)await present(Buffer.from(png));
        }).catch(()=>{failed=true}).finally(()=>{count--});
      },
      async flush(){
        await tail;
        need(!failed,'Screenshot receiver unavailable');
      }
    };
  }

  async function move(x,y){
    open();await page.mouse.move(x,y);
    pointer=[x,y];
  }
  async function glide(target,output,signal){
    const [x,y]=pointer,dx=target[0]-x,dy=target[1]-y;
    const steps=Math.min(5,Math.max(2,Math.ceil(Math.hypot(dx,dy)/150)));
    for(let i=1;i<=steps;i++){
      signal?.throwIfAborted();
      const start=performance.now(),u=i/steps,t=u*u*(3-2*u);
      await move(x+dx*t,y+dy*t);
      output.send(await shot(),i===steps);
      await sleep(Math.max(0,interval-(performance.now()-start)));
    }
  }
  async function click(){
    open();await page.mouse.down();await page.mouse.up();
  }
  async function settle(pre,action,output,prior,onFirst,signal,point){
    let last=MOVING,first=null,cleared=0,prepared=null;
    for(;;){
      const started=performance.now(),png=await shot();
      const stamp=performance.now(),light=indicator(png);
      // A removal is held for at least 440 ms and falls for 220 ms.
      // Reject a gap that could hide a whole removal or merge two waves.
      need(stamp-prior<440&&!(light===CLEARED&&last===CLEARED&&stamp-prior>=220),
        'Incomplete visual feedback');
      output.send(png,light!==last);
      if(light===CLEARED&&last!==CLEARED){
        const pic=frame(png,pre.geometry);
        const holes=pic.colors.filter(color=>color===EMPTY).length;
        need(holes>=3,'Missing visible removal');
        cleared+=holes;
        if(!first){
          first=pic;
          onFirst?.(Buffer.from(png));
          // The preceding MOVING capture began before this removal. While
          // locked the canvas ignores mousemove. Reserve a sampling interval
          // for the next capture and never queue a move beyond this wave.
          const deadline=Math.min(prior+440,started+220);
          if(point&&!signal?.aborted&&(point[0]!==pointer[0]||point[1]!==pointer[1])&&
              performance.now()+interval<deadline){
            await move(...point);
            need(performance.now()<prior+440,'Incomplete visual feedback');
            prepared=point;
          }
        }
      }else if(light===SETTLED||light===FAILED){
        const post=frame(png);
        need(isDeepStrictEqual(post.geometry,pre.geometry)&&!post.colors.includes(EMPTY),
          'Unexpected settled frame');
        const ok=light===SETTLED;
        need(ok===!!first,'Missing visual receipt');
        await output.flush();
        const result={ok,cleared,learned:ok?extract(pre,first,action,seed):[]};
        if(prepared)result.prepared=prepared;
        return result;
      }else need(light===MOVING||light===CLEARED,'Unexpected animation state');
      prior=started;
      last=light;
      await sleep(Math.max(0,interval-(performance.now()-started)));
    }
  }

  function play(observation,action,signal,onFirst,preparePoint){
    return exclusive(async()=>{
      signal?.throwIfAborted();
      const ticket=latest;
      need(ticket&&ticket.observation===observation,'Stale observation');
      const {view,png}=ticket;
      function intact(){
        need(Buffer.isBuffer(observation.png)&&png.equals(observation.png)&&
          isDeepStrictEqual(view,observation.view),'Observation changed');
      }
      intact();
      const pair=validate(action,view.geometry.n);
      const point=preparation(preparePoint,view.geometry);
      need(png.equals(await shot()),'Board changed');
      signal?.throwIfAborted();
      const output=stream();
      try{
        await glide(pos(view.geometry,pair.slice(0,2)),output,signal);
        await output.flush();
        intact();
        signal?.throwIfAborted();
      }catch(err){
        // Only the simulated cursor moved. Restore a cursor-free image
        // before returning control, so another observe() sees clean pixels.
        if(!closing){
          await move(-10,-10);
          output.send(await shot());
          await output.flush();
        }
        throw err;
      }
      latest=null;
      try{
        // Once selection starts, finish the pair even if the owner stops.
        await click();
        const selected=await shot();
        need(indicator(selected)===SELECTED,'Selection not acknowledged');
        output.send(selected);
        await glide(pos(view.geometry,pair.slice(2)),output);
        const beforePress=performance.now();
        await click();
        return await settle(view,pair,output,beforePress,onFirst,signal,point);
      }catch(e){
        // An interrupted pair may have left a selected tile behind.
        interrupt?.(e);
        void close();
        throw e;
      }
    },60000);
  }
  return Object.freeze({observe,play,close});
}
module.exports={openSurface};
