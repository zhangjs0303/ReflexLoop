'use strict';
// Exercise edits in the dedicated offline browser, never the OS clipboard.
// The owner teaches and corrects. The public host sees no exception values.
const assert=require('node:assert/strict');
const {openSheet}=require('../examples/teach/sheet-server.cjs');
const idle={status:'idle',offerId:null,written:0,held:0};
let phase='startup';
async function check(){
  const {page,host,close}=await openSheet({headless:true});
  const issues=[];
  page.setDefaultTimeout(4500);
  page.on('pageerror',()=>issues.push('page error'));
  page.on('request',()=>issues.push('unexpected request'));
  const click=id=>page.locator('#'+id).click();
  const cell=(r,c)=>page.locator('#grid button[data-r="'+r+'"][data-c="'+c+'"]');
  const seats=c=>page.locator('#grid button[data-c="'+c+'"]').allTextContents();
  const dialog=page.locator('#feedback');
  async function fits(){
    assert(await dialog.isVisible());
    assert(await dialog.evaluate(d=>{
      const b=d.getBoundingClientRect();
      return d.open&&b.width>0&&b.left>=-1&&b.right<=window.innerWidth+1&&
        d.scrollWidth<=d.clientWidth+1&&document.documentElement.scrollWidth<=window.innerWidth+1;
    }));
  }
  async function draft(row2,row5){
    assert.deepEqual(await seats(3),['西安',row2,'上海','上海',row5,'合肥','南京','']);
    const n=1+Number(!!row2)+Number(!!row5);
    assert.equal(await page.textContent('#written'),String(n));
    assert.equal(await page.textContent('#held'),String(4-n));
    assert.deepEqual(await host.status(),idle);
  }
  async function teach(){
    await cell(0,1).click();await cell(1,1).click();await click('teach');
  }
  async function submit(){
    await fits();await click('feedback-ok');
    assert(!await dialog.isVisible());
    assert.deepEqual(await host.status(),idle);
  }
  try{
    phase='owner lesson';
    await teach();await click('arm');await click('next');await draft('西安','上海');
    phase='desktop preview and cancellation';
    await cell(1,3).click();await fits();
    assert.equal(await page.inputValue('#field'),'');
    const fields=await page.locator('#field option').evaluateAll(os=>os.map(o=>o.value).sort());
    assert.deepEqual(fields,['','品名','数量'].sort());
    await draft('西安','上海');
    await click('feedback-back');
    assert(!await dialog.isVisible());await draft('西安','上海');
    phase='keep both explanations';
    await cell(1,3).click();assert.equal(await page.inputValue('#field'),'');
    await submit();await draft('','');
    phase='mobile preview and cancellation';
    await page.setViewportSize({width:390,height:844});
    await cell(4,3).click();await fits();await click('feedback-back');
    await draft('','');
    phase='allow the other item with the same quantity';
    await cell(4,3).click();await submit();await draft('','上海');
    phase='undo restores both holds and the ability to resolve them again';
    await click('undo');await draft('','');
    await cell(4,3).click();await submit();await draft('','上海');
    phase='new order numbers, changed quantity and column order';
    const raw=['数量\t城市\t订单号\t品名','1\t苏州\tM101\t桌布','9\t\tM101\t理线带',
      '3\t厦门\tM102\t桌面','6\t\tM102\t脚轮','8\t\tM102\t支架'].join('\n');
    await click('import');await page.fill('#raw',raw);await click('load');
    assert.deepEqual(await seats(1),['苏州','','厦门','','']);
    await click('apply');
    assert.deepEqual(await seats(1),['苏州','','厦门','厦门','厦门']);
    assert.equal(await page.textContent('#held'),'1');
    assert.deepEqual(await host.status(),idle);
    phase='new lesson and delegated sample';
    await page.setViewportSize({width:1300,height:860});
    await click('reset');await click('demo');await teach();
    await click('delegate');
    const offer=await host.status();
    assert.equal(offer.status,'offered');
    assert.equal((await host.arm(offer.offerId)).status,'armed');
    await click('next');
    assert.deepEqual(await host.status(),{...idle,status:'done',written:3,held:1});
    phase='explicit field and clearing the previous delegated receipt';
    await cell(1,3).click();await fits();
    // A programmatic change cannot authorize a different, unpreviewed rule.
    await page.locator('#field').evaluate(el=>{el.value='品名'});
    await click('feedback-ok');
    assert.deepEqual(await host.status(),{...idle,status:'done',written:3,held:1});
    await cell(1,3).click();await fits();
    await page.selectOption('#field',{value:'品名'});
    await page.locator('#feedback-ok').evaluate(el=>el.click());
    assert(await dialog.isVisible());
    assert.deepEqual(await host.status(),{...idle,status:'done',written:3,held:1});
    assert.equal(await page.inputValue('#field'),'品名');
    assert.match(await page.textContent('#feedback-impact'),/清空 1 格/);
    await submit();await draft('','上海');
    await assert.rejects(host.arm(offer.offerId));
    assert.deepEqual(await host.status(),idle);
    assert.deepEqual(issues,[]);
  }finally{await close()}
  console.log('Offline sheet corrections passed. Preview, cancellation, holds, owner feedback, undo, new columns and private status verified.');
}
check().catch(()=>{
  console.error('Sheet feedback browser check failed during '+phase+'.');
  process.exitCode=1;
});
