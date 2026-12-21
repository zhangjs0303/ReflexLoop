'use strict';
// Synthetic controls in a private, offline browser. Real Apple Vision,
// scripted decisions, no desktop capture and no model calls.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createCuePageRouter}=require('../page.cjs');
const {createMacRegionTargets}=require('../regions.cjs');
const {rgbPlane}=require('../sdk.cjs');
let chromium;
try{({chromium}=require('playwright'));}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}
const onMac={skip:process.platform!=='darwin'||!chromium,timeout:90000};
const viewport={width:640,height:376};
const rectangles=()=>[56,224].map(y=>({x:40,y,width:560,height:128}));
const first=['ORANGE','LEMON'],swapped=['LEMON','ORANGE'],changed=['MANGO','ORANGE'];
const expected=words=>rectangles().map((box,i)=>({...box,text:words[i]}));
const color={ORANGE:0xd65111,LEMON:0xfbde17,MANGO:0x2276a1};
const hex=value=>'#'+value.toString(16).padStart(6,'0');
const counts=reader=>{
  const {scans,reused,rechecks}=reader.stats();
  return [scans,reused,rechecks];
};

async function fixture(t){
  const b=await chromium.launch({headless:true,args:['--disable-gpu','--disable-background-networking']});
  const requests=[];
  t.after(async()=>{await b.close();assert.deepEqual(requests,[]);});
  const page=await b.newPage({viewport,deviceScaleFactor:1,offline:true,serviceWorkers:'block'});
  await page.route('**/*',r=>{requests.push(r.request().resourceType());return r.abort();});
  await page.setContent('<!doctype html><style>body{margin:0;background:white}'+
    'header{height:40px;font:bold 25px/40px Arial;text-align:center}'+
    'button{position:absolute;appearance:none;border:0;padding:0;background:#efefef;'+
    'color:black;text-align:center;font:bold 64px/128px Arial,sans-serif;'+
    'left:40px;width:560px;height:128px}button[data-picked]{background:#98ff33}</style>');
  await page.evaluate(()=>{
    window.epoch=0;window.presses=[];
    document.addEventListener('click',e=>{
      window.presses.push([e.isTrusted,e.clientX,e.clientY,e.target.textContent]);
      e.target.dataset.picked='';window.epoch++;
    });
  });
  async function render(words,header){
    return page.evaluate(({words,header})=>{
      const bar=document.createElement('header');
      bar.style.background=header;bar.textContent='Preview '+(++window.epoch);
      document.body.replaceChildren(bar);
      words.forEach((word,index)=>{
        const control=document.createElement('button');
        control.textContent=word;control.style.top=(56+168*index)+'px';document.body.append(control);
      });
      return window.epoch;
    },{words,header:hex(header)});
  }
  async function frame(words,header){
    const version=await render(words,header);
    const png=await page.screenshot({type:'png',scale:'css'});
    return {...viewport,version,png};
  }
  return {page,frame,render};
}

test('Mac reuses exact button images across header and position changes but rereads a changed label',
  onMac,async t=>{
    const {frame}=await fixture(t);
    const grants=[];
    const read=createMacRegionTargets({regions({version}){
      grants.push(version);return rectangles();
    }});
    t.after(()=>read.close());
    const cold=await frame(first,color.ORANGE);
    assert.deepEqual(await read(cold),expected(first));
    assert.deepEqual(counts(read),[2,0,0]);
    assert.deepEqual(await read(cold),expected(first));
    assert.deepEqual(counts(read),[2,0,1]);
    await assert.rejects(read(cold));
    const tick=await frame(first,color.LEMON);
    assert.ok(!cold.png.equals(tick.png));
    assert.deepEqual(await read(tick),expected(first));
    assert.deepEqual(counts(read),[2,2,1]);
    const moved=await frame(swapped,color.LEMON);
    assert.deepEqual(await read(moved),expected(swapped));
    assert.deepEqual(counts(read),[2,4,1]);
    const renamed=await frame(changed,color.MANGO);
    assert.deepEqual(await read(renamed),expected(changed));
    assert.deepEqual(counts(read),[3,5,1]);
    assert.deepEqual(grants.slice(-3),[tick.version,moved.version,renamed.version]);
    // A change outside both crops cannot pass the second check in a single
    // render epoch. The same header change across new epochs was legitimate.
    const stale=await frame(changed,color.LEMON);
    await assert.rejects(read({...stale,version:renamed.version}));
    await assert.rejects(read(renamed));
  });

test('cached text never selects a button, overrides a fresh choice or substitutes for the second grant',
  onMac,async t=>{
    const {page,render}=await fixture(t);
    let grants=0,decisions=0,permits=0,checks=0,withdraw=false,words;
    const readTargets=createMacRegionTargets({regions(){
      grants++;
      return withdraw&&grants%2===0?[]:rectangles();
    }});
    t.after(()=>readTargets.close());
    const router=createCuePageRouter({
      page,context:'region-test',reversibleSurface:true,direct:true,authority:()=> 'offline-fixture',
      epoch:()=>page.evaluate(()=>window.epoch),
      awaitChoice:()=>render(words,0xeeeeee),
      readTargets,
      decide({cue}){
        // Only this synthetic decision callback decodes the cue. The text
        // reader receives the full current list and authorized boxes only.
        const marker=rgbPlane(cue).pixels.readUIntBE(3*(10*viewport.width+10),3);
        const text=Object.keys(color).find(word=>color[word]===marker);
        assert.ok(text);
        decisions++;
        return {op:'select',text};
      },
      permit({action}){
        permits++;
        return rectangles().some(r=>action.x===r.x+r.width/2&&action.y===r.y+r.height/2);
      },
      async checkOutcome({target}){
        checks++;
        return await page.evaluate(label=>document.querySelector('button[data-picked]')?.textContent===label,target.text);
      }
    });
    t.after(()=>router.close());
    async function choose(cue,rows){
      words=rows;await render([],color[cue]);
      return router.run({scope:'preview',goal:'Select the option indicated by the previous color.',timeoutMs:30000});
    }
    for(const [cue,rows] of [['ORANGE',first],['LEMON',first],['LEMON',swapped]]){
      const turn=await choose(cue,rows);
      assert.equal(turn.status,'selected',JSON.stringify(turn));
      assert.equal(turn.grounding.reads,2);
    }
    assert.deepEqual(counts(readTargets),[2,4,3]);
    assert.deepEqual([grants,decisions,permits,checks],[6,3,3,3]);
    const clicks=[[true,320,120,'ORANGE'],[true,320,288,'LEMON'],[true,320,120,'LEMON']];
    assert.deepEqual(await page.evaluate(()=>window.presses),clicks);
    withdraw=true;
    const blocked=await choose('ORANGE',swapped);
    assert.equal(blocked.dispatched,false);
    assert.notEqual(blocked.status,'selected');
    assert.deepEqual([grants,decisions,permits,checks],[8,4,3,3]);
    assert.deepEqual(await page.evaluate(()=>window.presses),clicks);
  });
