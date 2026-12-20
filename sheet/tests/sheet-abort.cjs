'use strict';
// Real browser + local socket, intentionally faulty offline client.
const assert=require('node:assert/strict');
const {handoff,toolPrefix}=require('../src/sheet-session.cjs');
const {remote}=require('../src/sheet-link.cjs');
const {openSheet}=require('../examples/teach/sheet-server.cjs');
async function main(){
  const ui=await openSheet(),{page,host}=ui;
  page.setDefaultTimeout(3500);
  const click=id=>page.locator('#'+id).click();
  const offer=async()=>{await click('delegate');return (await host.status()).offerId};
  const unmodified=async()=>{
    await click('next');
    assert.deepEqual(await page.locator('#grid button[data-c="3"]').allTextContents(),
      ['西安','','上海','','','合肥','南京','']);
    assert.equal(await page.textContent('#written'),'0');
  };
  try{
    for(const i of [0,1])await page.locator('#grid button[data-r="'+i+'"][data-c="1"]').click();
    await click('teach');
    const expiring=await offer();
    await assert.rejects(host.arm(expiring,Date.now()-1));
    assert.equal((await host.status()).status,'offered');
    await click('cancel');
    for(const mode of ['declined','lost','escape','replace']){
      const id=await offer();
      let replacement,checked=false;
      await assert.rejects(handoff(host,id,async(socket,accept)=>{
        const client=remote(socket);
        accept({type:'session'});
        for(const op of ['status','arm']){
          const input=op==='arm'?{offerId:id}:{};
          accept({type:'tool_call',tool:toolPrefix+op,input,callId:op});
          const reply=await client.status();
          assert.equal(reply.status,'offered');
          if(op==='arm')assert.equal((await client.arm(id)).status,'armed');
          accept({type:'tool_result',status:'completed',callId:op});
        }
        // While the client thinks it has acknowledged, no sheet can run.
        assert.equal((await host.status()).status,'offered');
        assert(await page.locator('#next').isDisabled());
        if(mode==='escape'||mode==='replace'){
          await page.keyboard.press('Escape');
          assert.equal((await host.status()).status,'canceled');
          if(mode==='replace')replacement=await offer();
        }
        checked=true;
        if(mode==='lost')throw Error('Simulated offline disconnect');
        accept({type:'final',text:mode==='declined'?'STOP':'ARMED'});
        return {version:'1.0'};
      }));
      assert(checked);
      if(replacement){
        assert.notEqual(id,replacement);
        assert.equal((await host.status()).offerId,replacement);
        await click('cancel');
      }
      assert.equal((await host.status()).status,'canceled');
      await unmodified();
    }
    console.log('Browser verified deadline, declined activation, disconnect, Esc, replacement and untouched cells.');
  }finally{await ui.close()}
}
main().catch(err=>{console.error(err);process.exitCode=1});
