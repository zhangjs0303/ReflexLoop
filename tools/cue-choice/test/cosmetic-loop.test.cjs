'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {EventEmitter}=require('node:events');
const {createCuePageRouter}=require('../page.cjs');
const {encodePlane,rgbPlane}=require('../sdk.cjs');
const {record}=require('../word-route.cjs');
const {render}=require('../motion-proof.cjs');

function fixture(fault){
  const page=new EventEmitter(),main={},actions=[];
  const width=80,height=60;
  let n=0,epoch=1,reads=0,permit=false;
  page.isClosed=()=>false;
  page.viewportSize=()=>({width,height});
  page.mainFrame=()=>main;
  page.screenshot=async()=>{
    const pixels=Buffer.alloc(width*height*3,epoch===1?245:epoch===2?230:190);
    for(let i=0;i<3;i++){
      pixels[i]=n%2?80:100;
      pixels[i+3]=n%2?100:80;
    }
    n++;
    if(permit&&fault==='pixel')pixels[3*(28*width+8)]=47;
    return encodePlane({width,height,pixels}).png;
  };
  page.mouse={click:async(x,y)=>{actions.push({x,y});epoch++;}};
  const host=createCuePageRouter({context:'offscreen',page,direct:true,
    reversibleSurface:true,cosmetic:{x:0,y:0,width:2,height:1},
    authority:()=> 'one',epoch:()=>epoch,awaitChoice:()=>{epoch++;},
    permit(){permit=true;return true;},
    readTargets(){
      reads++;
      const cross=fault==='other'||(fault==='again'&&reads===2);
      return [{text:'First',x:cross?1:2,y:0,width:30,height:20},
        {text:'Second',x:0,y:28,width:32,height:20}];
    },
    decide(){return {op:'select',text:'Second'};},
    checkOutcome({after}){return rgbPlane(after).pixels[200]===190;}
  });
  return {host,actions};
}

test('a moving pair still excludes every authorized control including non-selected controls',async()=>{
  for(const fault of [null,'other','again','pixel']){
    const {host,actions}=fixture(fault);
    try{
      assert.equal((await host.calibrate()).points,2);
      const result=await host.run({scope:'preview',goal:'Choose the requested label.'});
      if(!fault){
        assert.equal(result.status,'selected',JSON.stringify(result));
        assert.deepEqual(actions,[{x:16,y:38}]);
        assert.deepEqual(host.motion(),{dispatched:1,crossPhase:1});
      }else{
        assert.notEqual(result.status,'selected');
        if(fault!=='pixel')assert.equal(result.reason,'overlap');
        assert.deepEqual(actions,[]);
        assert.equal(result.dispatched,false);
      }
    }finally{host.close();}
  }
});

let chromium;
try{({chromium}=require('playwright'));}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}
test('independent decoration on an offline Canvas preserves the ten-turn OCR and selection checks',
  {skip:!chromium||process.platform!=='darwin',timeout:90000},async()=>{
    const trace=await record({animated:true});
    assert.equal(trace.motion.dispatched,10);
    assert.equal(trace.steps.filter(s=>s.route==='local').length,5);
    // The independent animation clock may or may not change at the very last
    // guard. Test correctness in both cases without retrying for a collision.
    assert.match(render(trace),/FRAME CHECK/);
  });

test('both saved passes expose raw pre-click pairs and actual receipt pixels offline',
  {skip:!chromium,timeout:30000},async t=>{
    const browser=await chromium.launch({headless:true,args:['--disable-gpu','--disable-background-networking']});
    t.after(()=>browser.close());
    const page=await browser.newPage({offline:true,serviceWorkers:'block'});
    const url=pathToFileURL(path.join(__dirname,'../samples/motion.html')).href,errors=[];
    page.on('request',r=>{if(r.url()!==url&&!r.url().startsWith('data:'))errors.push(r.resourceType());});
    page.on('pageerror',e=>errors.push(e.message));
    page.on('console',msg=>{if(msg.type()==='error')errors.push(msg.text());});
    await page.goto(url);
    assert.equal(await page.locator('#batch option').count(),2);
    for(let n=0;n<2;n++){
      await page.selectOption('#batch',{index:n});
      const changed=[];
      for(let i=0;i<10;i++){
        await page.setViewportSize({width:i%2?340:1160,height:960});
        await page.locator('nav button').nth(i).click();
        const result=await page.evaluate(async()=>{
          const frames=[];
          for(const img of document.images){
            await img.decode();
            const canvas=document.createElement('canvas');
            canvas.width=canvas.height=480;
            const g=canvas.getContext('2d');g.drawImage(img,0,0);
            frames.push(g.getImageData(0,0,480,480).data);
          }
          const [a,b,receipt]=frames;
          let delta=0;
          for(let j=0;j<a.length;j+=4){
            if(a[j]===b[j]&&a[j+1]===b[j+1]&&a[j+2]===b[j+2])continue;
            const x=j/4%480,y=Math.floor(j/4/480);
            if(x<14||x>=90||y<14||y>=38)throw Error('outside the approved strip');
            delta++;
          }
          const y=parseInt(document.querySelector('#xy').textContent.split(',')[1],10);
          const offset=(y*480+10)*4;
          return {delta,display:document.getElementById('diff').textContent,
            selected:[...receipt.slice(offset,offset+3)],fits:document.documentElement.scrollWidth<=innerWidth+1};
        });
        assert.deepEqual(result.selected,[139,213,250]);
        const expectedRow=[1,2,3,4,5,4,2,4,4,1][i];
        assert.ok((await page.locator('#summary').textContent()).endsWith('第 '+expectedRow+' 行'));
        assert.ok(result.fits);
        assert.equal(result.display,'点前相差 '+result.delta+' 像素');
        if(result.delta){assert.equal(result.delta,648);changed.push(i+1);}
      }
      assert.deepEqual(changed,n?[5,6]:[8]);
    }
    assert.deepEqual(errors,[]);
  });
