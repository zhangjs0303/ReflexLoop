'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createCuePageRouter}=require('../page.cjs');
const {createWebTargets,rgbPlane}=require('../sdk.cjs');
let chromium;
try{({chromium}=require('playwright'));}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}

const viewport={width:320,height:218};
const goal='Preview Narrow for 0, Wide for 8 and Medium for 6.';
const alternate='Preview Wide for 0, Narrow for 8 and Medium for 6.';
const original=['Narrow','Medium','Wide'],swapped=['Wide','Medium','Narrow'];

// A read-only number disappears before the three reversible preview buttons
// are rendered. The two main prompts differ by a 6 x 2 bar in the digit.
function install(){
  const area=document.querySelector('main');
  window.epoch=0;
  window.showCue=digit=>{
    window.inputs=[];
    const c=document.createElement('canvas');
    c.width=221;c.height=110;
    const g=c.getContext('2d');
    g.fillStyle='#111';
    g.font='16px sans-serif';g.fillText('Layout',8,55);
    g.fillRect(100,40,10,16);g.clearRect(102,42,6,12);
    if(digit!==0)g.fillRect(102,47,6,2);
    if(digit===6)g.clearRect(108,42,2,5);
    area.replaceChildren(c);
    window.epoch++;
  };
  window.showChoices=names=>{
    area.replaceChildren(...names.map(name=>{
      const button=document.createElement('button');
      button.type='button';button.textContent=name;
      return button;
    }));
    window.epoch++;
  };
  for(const type of ['mousedown','mouseup','click'])area.addEventListener(type,e=>{
    window.inputs.push([type,e.isTrusted,e.clientX,e.clientY,e.target.textContent]);
    if(type==='click'&&e.isTrusted&&e.target.matches('button')){
      for(const b of area.children)b.setAttribute('aria-pressed',String(b===e.target));
      window.epoch++;
    }
  });
}

// Scripted teacher. It sees the same two pictures and goal as a normal
// teacher, with no access to the fixture's order, answer or current turn.
function teacher({cue,goal}){
  const {pixels,width}=rgbPlane(cue);
  const dark=(x,y)=>pixels[3*(y*width+x)]<100;
  const middle=dark(20+104,24+47),upperRight=dark(20+109,24+44);
  const wide=goal===alternate?!middle:middle;
  return {op:'select',text:!upperRight?'Medium':wide?'Wide':'Narrow'};
}

test('an offline preview remembers two tiny cue variants and resolves the chosen label again after reordering',
  {skip:!chromium,timeout:90000},async t=>{
    const browser=await chromium.launch({headless:true,args:['--disable-gpu','--disable-background-networking']});
    t.after(()=>browser.close());
    const page=await browser.newPage({offline:true,serviceWorkers:'block',viewport,
      deviceScaleFactor:1,acceptDownloads:false});
    let requests=0;
    await page.route('**/*',r=>{requests++;return r.abort();});
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>
      body{margin:0;padding:24px 20px;background:white;color:#181818;font:18px/24px sans-serif}
      main{display:grid;width:221px;gap:11px}
      button{display:block;appearance:none;box-sizing:border-box;width:221px;height:41px;
        border:0;padding:0;background:#efefef;color:black;font:inherit}
      button[aria-pressed=true]{background:#173656;color:white}
    </style><main></main>`);
    await page.evaluate(install);
    const read=createWebTargets({page,selector:'main > button'});
    const shot=()=>page.screenshot({type:'png',scale:'css',caret:'initial'});
    const decisions=[],grants=[],checks=[],cues=[],lists=[];
    let order,expected,deny=false;
    const router=createCuePageRouter({
      page,context:'layout-preview',authority:()=> 'isolated',reversibleSurface:true,variantRecall:'label-or-slot',
      epoch:()=>page.evaluate(()=>window.epoch),
      async awaitChoice(){
        await page.evaluate(names=>window.showChoices(names),order);
        lists.push(await shot());
      },
      readTargets:read,
      async permit({action,signal}){
        signal.throwIfAborted();
        grants.push({...action});
        return !deny&&page.evaluate(({x,y})=>document.elementFromPoint(x,y)?.matches('main > button')===true,action);
      },
      decide(view){
        decisions.push(view);
        return teacher(view);
      },
      async checkOutcome({target,before,after}){
        const labels=await page.locator('button[aria-pressed=true]').allTextContents();
        checks.push(labels);
        return labels.length===1&&labels[0]===expected&&target.text===expected&&
          before.equals(lists.at(-1))&&after.equals(await shot())&&!after.equals(before);
      }
    });
    try{
      async function run(digit,names,answer,mode,task=goal){
        order=names;expected=answer;
        await page.evaluate(n=>window.showCue(n),digit);
        cues.push(await shot());
        const called=decisions.length,permitted=grants.length,checked=checks.length;
        const result=await router.run({scope:'preview',goal:task,allowLocal:true,timeoutMs:30000});
        const local=mode==='local';
        assert.equal(decisions.length,called+Number(!local),JSON.stringify(result));
        if(!local){
          const view=decisions.at(-1);
          assert.deepEqual(Reflect.ownKeys(view).sort(),['cue','goal','height','png','width']);
          assert.equal(view.goal,task);
          assert.deepEqual(rgbPlane(view.cue),rgbPlane(cues.at(-1)));
          assert.deepEqual(rgbPlane(view.png),rgbPlane(lists.at(-1)));
        }
        const inputs=await page.evaluate(()=>window.inputs);
        const x=130,y=44+52*names.indexOf(answer);
        assert.equal(grants.length,permitted+1);
        assert.deepEqual(grants.at(-1),{op:'click',x,y});
        if(deny){
          assert.notEqual(result.status,'selected');
          assert.equal(result.dispatched,false);
          assert.deepEqual(inputs,[]);
          assert.equal(checks.length,checked);
          return;
        }
        assert.deepEqual([result.status,result.route,result.variantMode],['selected',local?'local':'agent',mode],
          JSON.stringify(result));
        assert.ok(result.dispatched);
        assert.equal(checks.length,checked+1);
        assert.deepEqual(checks.at(-1),[answer]);
        assert.deepEqual(inputs,['mousedown','mouseup','click'].map(type=>[type,true,x,y,answer]));
      }
      for(const mode of ['learn','shadow','shadow']){
        await run(0,original,'Narrow',mode);
        await run(8,original,'Wide',mode);
      }
      assert.equal(decisions.length,6);
      assert.ok(lists.every(b=>b.equals(lists[0])));
      const a=rgbPlane(cues[0]).pixels,b=rgbPlane(cues[1]).pixels;
      let difference=0;
      for(let j=0;j<a.length;j+=3)if(a.readUIntBE(j,3)!==b.readUIntBE(j,3))difference++;
      assert.equal(difference,12);
      await run(0,swapped,'Narrow','disambiguate');
      await run(8,swapped,'Wide','disambiguate');
      assert.equal(decisions.length,8);
      await run(0,['Wide','Narrow','Medium'],'Narrow','local');
      await run(8,['Medium','Wide','Narrow'],'Wide','local');
      assert.equal(decisions.length,8);
      assert.ok(!lists[6].equals(lists[0])&&lists[6].equals(lists[7]));
      assert.deepEqual(grants.slice(6,8),[grants[1],grants[0]]);
      await run(6,swapped,'Medium','learn');
      await run(8,original,'Wide','local');
      await run(0,original,'Wide','learn',alternate);
      await run(0,['Narrow','Compact','Wide'],'Narrow','learn');
      await run(0,original,'Narrow','local');
      assert.deepEqual([decisions.length,grants.length,checks.length],[11,15,15]);
      deny=true;
      await run(8,swapped,'Wide','local');
      assert.equal(requests,0);
    }finally{router.close();}
  });
