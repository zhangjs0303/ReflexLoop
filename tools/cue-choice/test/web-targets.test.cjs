'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
let chromium;
try{({chromium}=require('playwright'));}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}

// Only a reversible selection. The prompt disappears before the buttons
// are attached. The document contains no answer attribute or action hints.
const viewport={width:320,height:218},goal='Select the surface from the previous image.';
const rows=['Paper','Linen','Slate'];
const html=`<!doctype html><meta charset="utf-8"><style>
body{margin:0;padding:24px 20px;background:white;color:#181818;font:18px/24px sans-serif}
main{display:grid;width:221px;gap:11px}
button{display:block;appearance:none;box-sizing:border-box;width:221px;height:41px;border:0;
  padding:0;background:#efefef;color:black;font:inherit}
button[aria-pressed=true]{background:#173656;color:white}
</style><main></main>`;
function install(){
  const area=document.querySelector('main');
  window.epoch=0;
  window.promptScreen=word=>{
    window.presses=[];
    area.textContent=word;
    window.epoch++;
  };
  window.choiceScreen=names=>{
    area.replaceChildren(...names.map(text=>{
      const button=document.createElement('button');
      button.type='button';button.textContent=text;
      return button;
    }));
    window.epoch++;
  };
  area.addEventListener('mousedown',e=>window.presses.push([e.clientX,e.clientY,e.isTrusted]));
  area.addEventListener('click',event=>{
    if(event.isTrusted&&event.target.matches('button')){
      for(const item of area.children)item.setAttribute('aria-pressed',String(item===event.target));
      window.epoch++;
    }
  });
}

// Stub reports a literal answer only. No position, DOM access or candidate
// data. The fixture later checks every argument it actually received.
function scripted(answers,log){
  const queue=answers.slice();
  return (...args)=>{
    log.push(args);
    return {op:'select',text:queue.shift()};
  };
}

async function fixture(t,answers,{names=rows,move=false}={}){
  const {createCuePageRouter}=require('../page.cjs');
  const {createWebTargets,rgbPlane}=require('../sdk.cjs');
  const browser=await chromium.launch({headless:true,args:['--disable-gpu','--disable-background-networking']});
  t.after(()=>browser.close());
  const page=await browser.newPage({offline:true,serviceWorkers:'block',viewport,
    deviceScaleFactor:1,acceptDownloads:false});
  let requests=0;
  await page.route('**/*',route=>{requests++;return route.abort();});
  await page.setContent(html);
  await page.evaluate(install);
  const decisions=[],receipts=[],permissions=[];
  const shot=()=>page.screenshot({type:'png',scale:'css',caret:'initial'});
  let before;
  const router=createCuePageRouter({
    page,context:'reversible-buttons',authority:()=> 'one-session',reversibleSurface:true,direct:true,
    epoch:({page})=>page.evaluate(()=>window.epoch),
    async awaitChoice({page,signal}){
      signal.throwIfAborted();
      await page.evaluate(names=>window.choiceScreen(names),names);
      before=await shot();
    },
    readTargets:createWebTargets({page,selector:'main > button'}),
    async permit({page,action,signal}){
      signal.throwIfAborted();
      permissions.push({...action});
      if(move)await page.evaluate(()=>{
        document.querySelector('main').style.marginLeft='16px';
        window.epoch++;
      });
      // Every button, including every distractor, is authorized equally.
      return page.evaluate(({x,y})=>document.elementFromPoint(x,y)?.matches('main > button')===true,action);
    },
    decide:scripted(answers,decisions),
    async checkOutcome(view){
      receipts.push(view);
      const selected=await page.locator('button[aria-pressed=true]').allTextContents();
      return selected.length===1&&selected[0]===view.target.text&&view.after.equals(await shot());
    }
  });
  async function run(word){
    await page.evaluate(text=>window.promptScreen(text),word);
    const cue=await shot(),start=decisions.length;
    const result=await router.run({scope:'private-buttons',goal,allowLocal:false,
      timeoutMs:12000,dispatchWithinMs:8000});
    assert.equal(decisions.length,start+1);
    const args=decisions[start];
    assert.equal(args.length,2);
    const [view,options]=args;
    assert.deepEqual(Reflect.ownKeys(view).sort(),['cue','goal','height','png','width']);
    assert.deepEqual(Reflect.ownKeys(options),['signal']);
    assert.ok(options.signal instanceof AbortSignal);
    const {cue:old,png,...context}=view;
    assert.deepEqual(context,{goal,...viewport});
    assert.deepEqual(rgbPlane(old),rgbPlane(cue));
    assert.deepEqual(rgbPlane(png),rgbPlane(before));
    assert.ok(!cue.equals(before));
    assert.equal(requests,0);
    return {result,cue,before,presses:await page.evaluate(()=>window.presses)};
  }
  return {run,receipts,permissions,close:router.close};
}

test('the same button screen maps different literal decisions to their own centers',
  {skip:!chromium},async t=>{
    const f=await fixture(t,['Slate','Paper']);
    try{
      let previous;
      for(const i of [2,0]){
        const {result,cue,before,presses}=await f.run(rows[i]);
        assert.deepEqual([result.status,result.route,result.grounding?.status],
          ['selected','agent','matched'],JSON.stringify(result));
        const {target,action,cue:first,before:list}=f.receipts.at(-1);
        assert.deepEqual(first,cue);
        assert.deepEqual(list,before);
        const y=24+52*i;
        assert.deepEqual(target,{text:rows[i],x:20,y,width:221,height:41});
        assert.deepEqual(action,{op:'click',x:130,y:y+20});
        assert.deepEqual(f.permissions.at(-1),action);
        assert.deepEqual(presses,[[action.x,action.y,true]]);
        if(previous){
          assert.deepEqual(previous.before,before);
          assert.ok(!previous.cue.equals(cue));
        }
        previous={before,cue};
      }
      assert.deepEqual([f.receipts.length,f.permissions.length],[2,2]);
    }finally{f.close();}
  });

test('identical visible names cannot choose an arbitrary first control',{skip:!chromium},async t=>{
  const f=await fixture(t,['Linen'],{names:['Linen','Paper','Linen']});
  try{
    const {result,presses}=await f.run('Linen');
    assert.notEqual(result.status,'selected');
    assert.equal(result.dispatched,false);
    assert.deepEqual([f.permissions.length,f.receipts.length,presses],[0,0,[]]);
  }finally{f.close();}
});

test('moving the still-authorized button after target resolution invalidates the captured page',
  {skip:!chromium},async t=>{
    const f=await fixture(t,['Linen'],{move:true});
    try{
      const {result,presses}=await f.run('Linen');
      assert.notEqual(result.status,'selected');
      assert.equal(result.dispatched,false);
      assert.deepEqual([f.permissions.length,f.receipts.length,presses],[1,0,[]]);
    }finally{f.close();}
  });
