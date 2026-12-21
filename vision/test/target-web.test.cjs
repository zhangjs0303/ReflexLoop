'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createWebTargets}=require('../target-web.cjs');
const {createPixelPage}=require('../pixel-web.cjs');
const {image}=require('./raster.cjs');
let chromium;
try{({chromium}=require('playwright'));}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}
const denied={code:'web-targets-unavailable'};
const width=320,height=180;
const style='<style>body{margin:0;background:white} .pick{display:block;box-sizing:border-box;'+
  'width:120px;height:36px;font:16px/28px sans-serif;text-align:center;color:black;background:#eee}</style>';
const button='<button class="pick" data-private="unrelated">  North  </button>';

test('a caller must explicitly supply a CSS selector and a live host',()=>{
  assert.deepEqual(Object.keys(require('../target-web.cjs')),['createWebTargets']);
  const page={isClosed:()=>false};
  for(const k of ['context','mainFrame','screenshot','viewportSize','on','off'])page[k]=assert.fail;
  for(const selector of [undefined,1,{},false,null,'',' ','x'.repeat(2049)])
    assert.throws(()=>createWebTargets({page,selector}),denied);
  assert.throws(()=>createWebTargets({selector:'button'}),denied);
  assert.throws(()=>createWebTargets(Object.assign(Object.create({selector:'*'}),{page})),denied);
  page.isClosed=()=>true;
  assert.throws(()=>createWebTargets({page,selector:'button'}),denied);
});

test('bad, stale, aborted and concurrent reads fail before inspecting any markup',async()=>{
  const {EventEmitter}=require('node:events');
  const main={},png=image(40,16,()=>[36,34,35]);
  const frame={width:40,height:16,png,version:0};
  let release,shots=0,contexts=0;
  const page=Object.assign(new EventEmitter(),{
    isClosed:()=>false,mainFrame:()=>main,context:()=>{contexts++;},viewportSize:()=>({width:40,height:16}),
    screenshot(){shots++;return new Promise(resolve=>{release=resolve;});}
  });
  const read=createWebTargets({page,selector:'button'});
  for(const patch of [{width:1},{height:15},{version:null},{png:Buffer.alloc(4)}])
    await assert.rejects(read({...frame,...patch}),denied);
  await assert.rejects(read(frame,{signal:{}}),denied);
  await assert.rejects(read(frame,{signal:AbortSignal.abort()}),{name:'AbortError'});
  assert.equal(shots,0);
  for(const change of [()=>page.emit('framenavigated'),()=>page.emit('popup'),()=>false]){
    const pending=read(frame);
    await assert.rejects(read(frame),denied);
    release(change()?png:Buffer.alloc(0));
    await assert.rejects(pending,denied);
    assert.deepEqual(page.eventNames(),[]);
  }
  assert.equal(shots,3);
  assert.equal(contexts,0);
});

async function fixture(t,options={}){
  const browser=await chromium.launch({headless:true,args:['--disable-gpu']});
  t.after(()=>browser.close());
  const page=await browser.newPage({offline:true,serviceWorkers:'block',acceptDownloads:false,
    javaScriptEnabled:false,deviceScaleFactor:2,viewport:{width,height},...options});
  await page.route('**/*',r=>r.abort());
  const host=createPixelPage({page,context:'local-test',reversibleSurface:true,authorize:()=> 'render'});
  t.after(()=>host.close());
  const read=createWebTargets({page,selector:'.pick'});
  async function present(html){
    await page.setContent(style+html);
    const pin=await host.capture();
    return {pin,frame:{...pin,width,height}};
  }
  return {page,host,read,present};
}

test('only authorized visible text and CSS rectangles leave the isolated page', {skip:!chromium},async t=>{
  const {page,host,read,present}=await fixture(t);
  const {pin,frame}=await present(button+
    '<label class=pick for=toggle>South</label><div role=button class=pick><span>West</span></div>'+
    '<input id=toggle type=checkbox><button>Excluded</button>');
  const rows=await read(frame,{signal:new AbortController().signal});
  assert.deepEqual(rows,['North','South','West'].map((text,i)=>({text,x:0,y:36*i,width:120,height:36})));
  assert.equal(await page.isChecked('#toggle'),false);
  const {x,y,width:w,height:h}=rows[1];
  const result=await host.act(pin,{op:'click',x:x+Math.floor(w/2),y:y+Math.floor(h/2)});
  assert.notDeepEqual(result.png,pin.png);
  assert.equal(await page.isChecked('#toggle'),true);
  await assert.rejects(read(frame),denied);
  const radio=await present('<label class=pick><input type=radio> East </label>');
  assert.deepEqual(await read(radio.frame),[{text:'East',x:0,y:0,width:120,height:36}]);
});

test('a page script cannot supply fake geometry, text, or a model hint', {skip:!chromium},async t=>{
  const {present,read}=await fixture(t,{javaScriptEnabled:true});
  const {frame}=await present(button+'<script>'+
    'Object.defineProperty(HTMLElement.prototype,"innerText",{get(){return "fake"}});'+
    'Element.prototype.getBoundingClientRect=()=>({left:3,right:6,top:9,bottom:12});'+
    'document.querySelectorAll=()=>[];</script>');
  assert.deepEqual(await read(frame),[{text:'North',x:0,y:0,width:120,height:36}]);
});

test('the target router can select a label without giving the decision callback a list or locator',
  {skip:!chromium},async t=>{
    const {createTargetRouter}=require('../target-router.cjs');
    const {page,host,present,read}=await fixture(t);
    const {frame}=await present(button+'<label class=pick for=box>South</label><input id=box type=checkbox>');
    const goal='Toggle the second choice';
    const router=createTargetRouter({host,direct:true,readTargets:read,
      decide(view,{signal}){
        assert.deepEqual(view,{goal,png:frame.png,width,height});
        signal.throwIfAborted();
        return {op:'select',text:'South'};
      },
      async checkOutcome({before,after,action,target}){
        assert.deepEqual(target,{text:'South',x:0,y:36,width:120,height:36});
        assert.deepEqual(action,{op:'click',x:60,y:54});
        return !before.equals(after)&&await page.isChecked('#box');
      }
    });
    const result=await router.run({scope:'isolated',goal,dispatchWithinMs:5000});
    assert.deepEqual([result.status,result.route],['selected','agent']);
    assert.deepEqual(router.counts(),{decisions:1,targetReads:1,outcomeChecks:1});
  });

test('reject the whole set if any match is hidden, disabled, ambiguous, or not plain visible text',
  {skip:!chromium},async t=>{
    const {present,read}=await fixture(t);
    const bad=[
      '<button class=pick hidden>Hidden</button>',
      '<fieldset disabled><button class=pick>Disabled</button></fieldset>',
      '<div inert><button class=pick>Inert</button></div>',
      '<label class=pick for=c>Blocked</label><input type=radio disabled id=c>',
      '<label class=pick for=f>Files</label><input type=file id=f>',
      '<button class=pick aria-label="Private answer">False name</button>',
      '<button class=pick aria-labelledby=h>Alternate</button><span id=h>Hint</span>',
      '<button class=pick aria-disabled=true>Paused</button>',
      '<button class=pick>Same<span style="display:none">Extra</span></button>',
      '<button class=pick>More<br>Lines</button>',
      '<button class=pick>north</button>',
      '<span class=pick>Unclickable</span>',
      '<button class=pick style="position:absolute;left:260px">Clipped</button>',
      '<button class=pick style="color:#eee">Flat</button>',
      '<button class=pick style="font-size:0">Ghost</button>',
      '<button class=pick style="transform:scale(0.9)">Scaled</button>',
      '<div style="zoom:1.1"><button class=pick>Zoom</button></div>',
      '<button class=pick style="opacity:0">Transparent</button>',
      '<button class=pick style="pointer-events:none">Inactive</button>',
      '<button class=pick style="position:absolute;top:0;left:0">Overlap</button>',
      '<style>button::before{content:"Injected"}</style>',
      '<div style="position:absolute;top:16px;left:57px;width:6px;height:6px;background:black"></div>',
      '<div style="position:absolute;inset:0;background:white;pointer-events:none"></div>',
      '<iframe srcdoc="empty"></iframe>'
    ];
    for(const html of bad)await assert.rejects(read((await present(button+html)).frame),denied,html);
    await assert.rejects(read((await present('<button>Outside</button>')).frame),denied);
  });

test('a change during the final screenshot invalidates both pixels and same-paint replacements',
  {skip:!chromium},async t=>{
    const {page,present,read}=await fixture(t);
    const original=page.screenshot.bind(page);
    for(const change of ['paint','replacement','abort']){
      const {frame}=await present(button);
      const ctl=new AbortController();
      let shots=0;
      page.screenshot=async opts=>{
        assert.deepEqual(opts,{type:'png',scale:'css',fullPage:false,caret:'initial'});
        if(++shots===2){
          if(change==='abort')ctl.abort();
          else if(change==='replacement')await page.evaluate(()=>{
            const el=document.querySelector('button');
            el.replaceWith(el.cloneNode(true));
          });
          else await page.evaluate(()=>{document.body.style.background='red';});
        }
        return original(opts);
      };
      try{
        await assert.rejects(read(frame,{signal:ctl.signal}),change==='abort'?{name:'AbortError'}:denied);
        assert.equal(shots,2);
      }finally{page.screenshot=original;}
    }
    assert.equal((await read((await present(button)).frame)).length,1);
  });
