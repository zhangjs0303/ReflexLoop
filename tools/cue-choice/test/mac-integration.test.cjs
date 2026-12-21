'use strict';
// Offline integration of the local text reader and the named choice adapter.
// All images below belong to this fixture. No real model, client or desktop.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createCuePageRouter}=require('../page.cjs');
const {createMacTargets}=require('../mac.cjs');
const {pairTargetTeacher}=require('../teacher.cjs');
const {proposeRectangles}=require('../rectangles.cjs');
const {rgbPlane}=require('../sdk.cjs');
let chromium;
try{({chromium}=require('playwright'));}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}

test('native OCR labels two approved rows, checks both grants and clicks only current pixels',
  {skip:process.platform!=='darwin'||!chromium,timeout:90000},async t=>{
    const b=await chromium.launch({headless:true,args:['--disable-gpu','--disable-background-networking']});
    t.after(()=>b.close());
    const viewport={width:640,height:344};
    const page=await b.newPage({viewport,offline:true,serviceWorkers:'block',deviceScaleFactor:1});
    const requests=[];
    await page.route('**/*',route=>{requests.push(route.request().resourceType());return route.abort();});
    await page.setContent('<!doctype html><style>body{margin:0;background:white}'+
      'button{display:block;border:0;padding:0;margin:0;position:absolute;appearance:none;'+
      'background:#efefef;color:black;text-align:center;font:bold 64px/128px Arial,sans-serif;'+
      'left:40px;width:560px;height:128px}button[data-picked]{background:#98ff33}</style>'+
      '<button style="top:24px">LEMON</button>');
    await page.evaluate(()=>{
      window.epoch=1;window.events=[];
      window.nextScreen=()=>{
        document.body.innerHTML='<button style="top:24px">ORANGE</button><button style="top:192px">LEMON</button>';
        window.epoch++;
      };
      document.addEventListener('click',event=>{
        if(event.target.tagName!=='BUTTON')return;
        window.events.push([event.isTrusted,event.clientX,event.clientY,event.target.innerText]);
        event.target.dataset.picked='';window.epoch++;
      });
    });
    let grants=0,permits=0,decisions=0,checks=0;
    // The owner knows the entire image is this reversible two-button
    // fixture. Only its two original surfaces may receive an input.
    const authorized=[24,192].map(y=>({x:40,y,width:560,height:128}));
    const readTargets=createMacTargets({regions({png,version}){
      grants++;
      const proposed=proposeRectangles(png);
      assert.equal(version,2);
      assert.deepEqual(proposed,authorized);
      return authorized;
    }});
    t.after(()=>readTargets.close());
    const initial=await page.screenshot({type:'png',scale:'css'});
    let list;
    const router=createCuePageRouter({
      page,context:'owner-test',reversibleSurface:true,direct:true,authority:()=> 'local-fixture',
      epoch:({page})=>page.evaluate(()=>window.epoch),
      async awaitChoice(){
        await page.evaluate(()=>window.nextScreen());
        list=await page.screenshot({type:'png',scale:'css'});
      },
      permit({action}){
        permits++;
        return authorized.some(r=>action.x===r.x+r.width/2&&action.y===r.y+r.height/2);
      },
      readTargets,
      decide:pairTargetTeacher({decide(view){
        // Fixed transport reply. The point and text inventory are hidden
        // from this stub. It exercises the real two-image labeling bridge.
        decisions++;
        assert.deepEqual(Object.keys(view).sort(),['goal','height','png','width']);
        assert.equal(grants,0);
        assert.deepEqual(rgbPlane(view.png).pixels,
          Buffer.concat([rgbPlane(initial).pixels,rgbPlane(list).pixels]));
        return {op:'select',text:'LEMON'};
      }}),
      async checkOutcome({target,action,after}){
        checks++;
        const events=await page.evaluate(()=>window.events);
        assert.deepEqual(events,[[true,320,256,'LEMON']]);
        assert.equal(action.x,320);assert.equal(action.y,256);
        assert.equal(target.text,'LEMON');
        assert.equal(rgbPlane(after).pixels.readUIntBE(3*(640*210+60),3),0x98ff33);
        return true;
      }
    });
    try{
      const result=await router.run({scope:'preview',goal:'Select the earlier label.',timeoutMs:60000});
      assert.equal(result.status,'selected',JSON.stringify(result));
      assert.equal(result.grounding.status,'matched');
      assert.deepEqual([grants,permits,decisions,checks],[2,1,1,1]);
      assert.equal(readTargets.stats().completed,1);
      assert.equal(readTargets.stats().cacheHits,1);
      assert.deepEqual(requests,[]);
    }finally{router.close();}
  });
