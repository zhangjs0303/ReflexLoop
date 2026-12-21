'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createWebSelection,createWebTargets}=require('../target-web.cjs');
let chromium;
try{({chromium}=require('playwright'));}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}
const denied={code:'web-targets-unavailable'},live={skip:!chromium};
const width=360,height=240;
const style='<style>body{margin:0;background:white;font:16px/24px sans-serif;color:black}'+
  '.item,p{display:block;box-sizing:border-box;width:230px;height:38px;padding:7px 10px;margin:0}'+
  'label input{position:relative;left:.5px;margin:0 12px 0 0}'+
  '.item:has(:checked),[aria-selected=true],[aria-checked=true]{background:#ddd}</style>';
const caption='<p>Teal</p>';
const pair='<label class=item><input id=a type=radio name=hue value=one>Amber</label>'+
  '<label class=item><input id=b type=radio name=hue value=two>Teal</label>';
const standard=caption+'<main>'+pair+'</main>';

async function fixture(t,html=standard){
  const browser=await chromium.launch({headless:true,args:['--disable-gpu']});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width,height},deviceScaleFactor:2,
    offline:true,serviceWorkers:'block',acceptDownloads:false,javaScriptEnabled:false});
  await page.route('**/*',r=>r.abort());
  const show=html=>page.setContent(style+html);
  await show(html);
  let version=0;
  async function capture(){
    const png=await page.screenshot({type:'png',scale:'css',fullPage:false,caret:'initial'});
    return {png,width,height,version:++version};
  }
  function reader(opts={}){
    const read=createWebSelection({page,selector:'.item',...opts});
    t.after(()=>read.close());
    return read;
  }
  return {page,show,reader,capture};
}

test('selection is opt-in, validates reference and releases its two lifecycle listeners',()=>{
  const {EventEmitter}=require('node:events');
  const page=Object.assign(new EventEmitter(),{isClosed:()=>false});
  for(const name of ['context','mainFrame','screenshot','viewportSize'])page[name]=assert.fail;
  assert.equal(typeof createWebSelection,'function');
  assert.throws(()=>createWebSelection({page}),denied);
  for(const reference of ['',null,false,42,{},' '.repeat(4),'p'.repeat(2049)])
    assert.throws(()=>createWebSelection({page,selector:'label',reference}),denied);
  assert.deepEqual(page.eventNames(),[]);
  const read=createWebSelection({page,selector:'label'});
  assert.equal(typeof read.close,'function');
  read.close();read.close();
  assert.deepEqual(page.eventNames(),[]);
});

test('native controls report outward-rounded indicator bounds and no events, with optional independent text',
  live,async t=>{
    const {page,reader,capture}=await fixture(t);
    await page.evaluate(()=>{
      window.inputs=[];
      for(const event of ['pointerdown','keydown','click','input','change'])
        document.addEventListener(event,()=>window.inputs.push(event),true);
    });
    const read=reader({reference:'p'}),frame=await capture(),initial=await read(frame);
    assert.deepEqual(Object.keys(initial).sort(),['group','indicators','reference','rows','selected']);
    assert.match(initial.group,/^[a-f0-9]{64}$/);
    assert.equal(initial.selected,-1);
    assert.equal(initial.reference,'Teal');
    assert.deepEqual(initial.rows,['Amber','Teal'].map((text,i)=>
      ({text,x:0,y:(i+1)*38,width:230,height:38})));
    const expected=await page.evaluate(()=>Array.from(document.querySelectorAll('input'),el=>{
      const r=el.getBoundingClientRect(),x=Math.floor(r.left),y=Math.floor(r.top);
      return {x,y,width:Math.ceil(r.right)-x,height:Math.ceil(r.bottom)-y};
    }));
    assert.deepEqual(initial.indicators,expected);
    const bare=await reader()(frame);
    assert.deepEqual(Object.keys(bare).sort(),['group','indicators','rows','selected']);
    assert.deepEqual(await createWebTargets({page,selector:'label'})(frame),initial.rows);
    for(const index of [1,0]){
      await page.evaluate(i=>{document.querySelectorAll('input')[i].checked=true;},index);
      const current=await capture();
      assert(!frame.png.equals(current.png));
      assert.deepEqual(await read(current),{...initial,selected:index});
    }
    assert.deepEqual(await page.evaluate(()=>window.inputs),[]);
    await assert.rejects(read(frame),denied);
    read.close();
    await assert.rejects(read(await capture()),denied);
  });

test('identical screenshots cannot hide different labels, controls, owners, bindings or navigation',
  live,async t=>{
    const {page,reader,capture}=await fixture(t);
    const read=reader({reference:'p'}),frame=await capture();
    let prev=await read(frame);
    for(const change of [
      ()=>{const a=document.querySelector('label'),b=a.cloneNode(false);b.append(...a.childNodes);a.replaceWith(b);},
      ()=>{const e=document.querySelector('input');e.replaceWith(e.cloneNode(true));},
      ()=>{const a=document.querySelector('main'),b=a.cloneNode(false);b.append(...a.childNodes);a.replaceWith(b);},
      ()=>{document.querySelector('input').value='different';},
      ()=>{for(const e of document.querySelectorAll('input'))e.name='renamed';},
      ()=>{const p=document.querySelector('p');p.replaceWith(p.cloneNode(true));},
      ()=>{history.pushState({},'','#next');}
    ]){
      await page.evaluate(change);
      const current=await capture();
      assert(current.png.equals(frame.png));
      const next=await read(current);
      assert.notEqual(prev.group,next.group);
      assert.deepEqual({...prev,group:next.group},next);
      prev=next;
    }
  });

test('an external radio is checked for visibility and membership but gets no in-row indicator',
  live,async t=>{
    const markup='<form id=f></form><input form=f id=a name=hue type=radio>'+
      '<label class=item for=a>Amber</label><input form=f id=b name=hue type=radio checked>'+
      '<label class=item for=b>Teal</label>';
    const {reader,capture,page,show}=await fixture(t,markup);
    const read=reader(),initial=await read(await capture());
    assert.deepEqual(initial.indicators,[null,null]);
    assert.equal(initial.selected,1);
    await page.evaluate(()=>{const form=document.querySelector('form');form.replaceWith(form.cloneNode());});
    assert.notEqual((await read(await capture())).group,initial.group);
    for(const bad of [
      markup+'<input type=radio name=hue form=f hidden>',
      markup+'<label for=a>Another name</label>',
      markup.replace('id=a','id=a style="display:none"'),
      markup.replace('id=a','id=a style="opacity:0"'),
      markup.replace('id=a','id=a disabled')
    ]){
      await show(bad);
      await assert.rejects(read(await capture()),denied);
    }
  });

test('only complete, enabled, unambiguous single-selection native inventories can be observed',
  live,async t=>{
    const {reader,capture,show}=await fixture(t);
    const read=reader();
    for(const bad of [
      pair+'<input type=radio name=hue>',
      pair+'<input type=radio name=hue disabled>',
      pair.replace('id=b','id=b disabled'),pair.replace('id=b','id=b hidden'),
      pair.replace('id=b','id=b readonly'),pair.replace('id=b','id=b aria-checked="true"'),
      pair.replace('id=b','id=b aria-label="Other"'),
      pair.replace('name=hue','name=shade'),pair.replaceAll('name=hue',''),
      pair.replace('type=radio','type=checkbox'),pair.replace('class=item','class=other'),
      pair.replace('class=item','class=item aria-disabled=true'),
      pair.replace('Amber','Teal'),'<fieldset disabled>'+pair+'</fieldset>'
    ]){
      await show(bad);
      await assert.rejects(read(await capture()),denied,bad);
    }
  });

test('a reference is unique, outside the group and visibly painted in its own rectangle',live,async t=>{
  const {reader,capture,show}=await fixture(t);
  const read=reader({reference:'p'});
  for(const prefix of ['',caption+caption,'<p> </p>','<p hidden>Teal</p>','<p style="color:white">Teal</p>',
    '<p aria-label="Other">Teal</p>','<p>Tea<br>l</p>','<p style="position:absolute">Teal</p>',
    caption+'<div style="position:absolute;inset:0;pointer-events:none"></div>']){
    await show(prefix+pair);
    await assert.rejects(read(await capture()),denied,prefix);
  }
  await show(pair.replace('Amber','<span>Amber</span>'));
  await assert.rejects(reader({reference:'span'})(await capture()),denied);
});

test('static ARIA groups require explicit single selection on every direct child and export no pixel hints',
  live,async t=>{
    const {reader,capture,show,page}=await fixture(t);
    const read=reader({reference:'p'});
    for(const [owner,role,attr] of [['radiogroup','radio','aria-checked'],['listbox','option','aria-selected']]){
      const markup=caption+'<div role="'+owner+'">'+['Amber','Teal'].map(v=>
        '<div class=item role="'+role+'" '+attr+'="false">'+v+'</div>').join('')+'</div>';
      await show(markup);
      const first=await read(await capture());
      assert.deepEqual(first.indicators,[null,null]);
      assert.equal(first.selected,-1);
      await page.evaluate(attr=>document.querySelector('.item').setAttribute(attr,'true'),attr);
      assert.deepEqual(await read(await capture()),{...first,selected:0});
      for(const bad of [
        markup.replaceAll('="false"','="true"'),markup.replace('="false"','="mixed"'),
        markup.replace(attr,'data-state'),markup.replace('class=item','class=other'),
        markup.replace('class=item','class=item aria-disabled=true'),
        markup.replace('<div role','<div aria-multiselectable=true role'),
        markup.replace('<div role','<div aria-owns=x role')
      ]){
        await show(bad);
        await assert.rejects(read(await capture()),denied,bad);
      }
    }
  });

test('a last-frame change of a radio binding blocks a read even when the bytes are unchanged',
  live,async t=>{
    const {page,reader,capture}=await fixture(t);
    const read=reader(),frame=await capture(),snap=page.screenshot.bind(page);
    await assert.rejects(read(frame,{signal:AbortSignal.abort()}),{name:'AbortError'});
    let count=0;
    page.screenshot=async options=>{
      const png=await snap(options);
      if(++count===2)await page.evaluate(()=>{document.querySelector('input').value='another';});
      return png;
    };
    try{await assert.rejects(read(frame),denied);}
    finally{page.screenshot=snap;}
    assert.equal(count,2);
    assert.equal((await read(await capture())).selected,-1);
  });
