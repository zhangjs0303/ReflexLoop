'use strict';
// Local sandbox only. Browser state and event history stay on the scoring
// side. No app-specific layout, target or state is passed to the learner.
const {chromium}=require('playwright');
const {createPixelPage}=require('./sdk.cjs');
const {createWebMarkLabels}=require('./web-mark-labels.cjs');
const {createSwitchPilot}=require('./switch-pilot.cjs');
const {textKey}=require('./switch-map.cjs');
const assert=require('node:assert/strict');
const defaults=[
  [['API',false],['DNS',false],['TLS',true],['VPN',false]],
  [['Push',true],['Mail',false],['Chat',false]],
  [['Blue',false],['Gold',true],['Gray',false],['Mint',false]]
];
const markup=`<!doctype html><html lang="en"><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<style>
*{box-sizing:border-box}body{font:17px Arial,sans-serif;margin:0;background:#f6f6f1;color:#171713}
header{height:72px;display:flex;align-items:center;justify-content:space-between;background:#171713;color:#fff;padding:0 42px}
header strong{font-size:24px}footer{position:absolute;bottom:18px;left:42px;font:15px monospace}
main{padding:24px 44px}section{display:flex;align-items:center;gap:30px;height:106px;padding:0 20px;border-bottom:2px solid #dfdfd9}
input{appearance:none;border:0;box-shadow:none;outline:0;width:52px;height:52px;flex-shrink:0;margin:0;cursor:pointer;background:#222527;border-radius:6px;background-repeat:no-repeat;background-position:center}
input:not(:checked){background-image:linear-gradient(#777,#777);background-size:26px 26px}
input:checked{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='26' height='26'%3E%3Cpath fill='%23baff41' d='M0 0H26V26H0z'/%3E%3Cpath fill='none' stroke='%23161616' stroke-width='3' d='M5 12l6 6L21 7'/%3E%3C/svg%3E")}
label{font:bold 40px/46px Arial,sans-serif;display:block;cursor:pointer;white-space:nowrap}
aside{background:linear-gradient(to right,#3e4550 55%,#bbbeb9 55%);height:30px;flex-grow:1;min-width:300px}
#notice{font:bold 24px monospace;background:#ff86ae;color:#131315;padding:6px 18px}
body[data-v="1"]{background:#e2e9f1}body[data-v="1"] main{padding:32px 110px}
body[data-v="1"] section{border:0;flex-direction:row-reverse;justify-content:flex-start;margin:0 0 20px;background:white;padding-right:75px;height:116px}
body[data-v="1"] input{border-radius:1px}body[data-v="2"]{background:#18191b;color:white}
body[data-v="2"] main{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;padding:74px 28px}
body[data-v="2"] section{flex-direction:column;gap:26px;height:295px;justify-content:center;min-width:0;background:#29292d;border:0;border-top:9px solid #ff86ae}
body[data-v="2"] input{border-radius:50%;background-color:#111}
</style>
<header><strong></strong><b id="notice" hidden>Review required</b><span>Sandbox / preview</span></header>
<main></main><footer>Local draft only · No changes published</footer></html>`;
async function openSettings(config=defaults){
  assert.ok(Array.isArray(config)&&config.length===3);
  for(const [i,panel] of config.entries()){
    assert.equal(panel.length,[4,3,4][i]);
    for(const [text,on] of panel){assert.ok(textKey(text).length<=16);assert.equal(typeof on,'boolean');}
  }
  const browser=await chromium.launch({headless:true,args:['--disable-gpu','--disable-background-networking']});
  try{
    const page=await browser.newPage({offline:true,serviceWorkers:'block',viewport:{width:900,height:570},deviceScaleFactor:1});
    await page.route('**/*',r=>r.abort());
    await page.setContent(markup);
    const control=await page.evaluateHandle(config=>{
      const main=document.querySelector('main'),notice=document.getElementById('notice');
      const events=[];
      let version=1,index=0,visit=0;
      const inputs=()=>[...main.querySelectorAll('input')];
      function show(i){
        visit++;version++;index=i;
        document.body.dataset.v=String(i);notice.hidden=true;
        document.querySelector('strong').textContent=['Services   /   Traffic','Notifications   /   Channels','Workspace   /   Views'][i];
        main.replaceChildren();
        for(const [j,[name,on]] of config[i].entries()){
          const section=document.createElement('section'),input=document.createElement('input');
          const label=document.createElement('label');
          label.textContent=name;
          input.type='checkbox';input.id=label.htmlFor='opt-'+j;input.checked=on;
          input.addEventListener('change',e=>{
            if(e.isTrusted){config[i][j][1]=input.checked;version++;}
          });
          section.append(input,label);if(i===0)section.append(document.createElement('aside'));
          main.append(section);
        }
      }
      document.addEventListener('click',e=>{
        events.push({x:e.clientX,y:e.clientY,trusted:e.isTrusted,text:e.target.labels?.[0]?.textContent??null});
      },true);
      show(0);
      function read(){
        return {version,visit,index,events:events.slice(),blocked:!notice.hidden,
          rows:inputs().map(el=>{
            const {x,y,width,height}=el.getBoundingClientRect();
            return {x,y,width,height,text:el.labels[0].textContent,on:el.checked,
              available:!el.disabled&&document.elementFromPoint(x+width/2,y+height/2)===el};
          })};
      }
      return {read,show,notice:show=>{notice.hidden=!show;version++;}};
    },config);
    const read=()=>control.evaluate(o=>o.read());
    let visit=1,freeze;
    function release(){freeze?.abort();freeze=undefined;}
    async function render(){
      await page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())));});
    }
    await render();
    const host=createPixelPage({page,context:'isolated-controls',reversibleSurface:true,
      authority:()=> 'private-local-preview',authorize:async()=>String((await read()).version)});
    const labels=createWebMarkLabels({page,selector:'main section > label'});
    async function permit({inventory,action,operation}){
      const {rows,blocked}=await read();
      const valid=!blocked&&inventory?.length===rows.length&&rows.every((r,i)=>r.available&&
        ['x','y','width','height','text'].every(k=>r[k]===inventory[i][k]));
      const allowed=valid&&(!action||rows.some(r=>r.x+r.width/2===action.x&&r.y+r.height/2===action.y));
      return {allowed,uniformPolarity:true,verifiedMarks:valid,sameMarkFamily:valid,
        ...(operation?{allowObservation:valid}:{})};
    }
    // A local test double, outside the learner. A real agent supplies its
    // own state reader. If checked is available, prefer reading it directly.
    async function nativeReader({text}){
      const {rows}=await read(),found=rows.filter(r=>r.text===text);
      if(found.length!==1)return {op:'stop'};
      return {op:'observed',text,on:found[0].on};
    }
    function connect({readState=nativeReader,pixelOCR,edgeTolerance=false,learnFromPeers=false,memory,lockedReturns=false}={}){
      assert.equal(typeof lockedReturns,'boolean');
      const returnLease=lockedReturns?()=>freeze&&{visit,signal:freeze.signal}:undefined;
      const recognize=pixelOCR===undefined?labels:require('./pixel-labels.cjs').createPixelLabels({recognize:pixelOCR});
      return createSwitchPilot({host,recognize,pairedMarks:true,watchVisit:()=>visit,returnLease,permit,readState,edgeTolerance,learnFromPeers,memory});
    }
    return {page,host,connect,read,labels,permit,nativeReader,
      async show(i){
        assert.ok([0,1,2].includes(i));release();
        const current=++visit;
        await control.evaluate((o,n)=>o.show(n),i);await render();
        // This fixture has no network, timers or animations. The owner
        // serializes requests and is the only external source of changes.
        if(current===visit)freeze=new AbortController();
      },
      async notice(on=true){release();await control.evaluate((o,value)=>o.notice(value),on);await render();},
      async close(){release();host.close();await browser.close();}};
  }catch(e){await browser.close();throw e;}
}
module.exports={openSettings,defaults};
