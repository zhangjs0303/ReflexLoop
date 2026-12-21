'use strict';

// A private, reversible Canvas with no DOM labels or input elements. The
// returned handle supports the fixture owner and independent test oracles.
// Keep it out of the recognizer, which receives unannotated PNG bytes only.
async function openSwitches(){
  const {chromium}=require('playwright');
  const browser=await chromium.launch({headless:true,args:['--disable-gpu','--disable-background-networking']});
  try{
    const viewport={width:820,height:540};
    const page=await browser.newPage({viewport,deviceScaleFactor:1,offline:true,serviceWorkers:'block',
      acceptDownloads:false});
    let blocked=0;
    await page.route('**/*',route=>{blocked++;return route.abort();});
    await page.setContent('<!doctype html><html lang="zh-CN"><meta charset="utf-8">'+
      '<style>body{margin:0}canvas{display:block}</style><canvas width="820" height="540"></canvas>');
    const owner=await page.evaluateHandle(()=>{
      const surface=document.querySelector('canvas'),g=surface.getContext('2d',{alpha:false});
      g.font='600 52px "PingFang SC",Arial,sans-serif';
      g.textBaseline='middle';
      let rows=[],version=0;
      const history=[];
      function track({x,y,width,height}){
        const shape=new Path2D();
        shape.roundRect(x,y,width,height,height/2);
        return shape;
      }
      function redraw(){
        g.fillStyle='#f6f6f2';
        g.fillRect(0,0,surface.width,surface.height);
        for(const row of rows){
          const cy=row.y+row.height/2;
          g.fillStyle='#151713';
          g.fillText(row.text,74,cy);
          g.fillStyle=row.on?'#bbeb67':'#c1c5ba';
          g.fill(track(row));
          g.fillStyle='white';
          g.beginPath();
          g.arc(row.x+(row.on?69:21),cy,16,0,2*Math.PI);
          g.fill();
        }
        version++;
      }
      function layout(items){
        if(!Array.isArray(items)||![3,4].includes(items.length))throw Error('invalid-switch-layout');
        rows=Array.from(items,(item,i)=>{
          if(!item||typeof item.text!=='string'||!item.text.trim()||item.text.length>64||
            g.measureText(item.text).width>510||typeof item.on!=='boolean')throw Error('invalid-switch-row');
          const cy=items.length===3?110+i*160:78+i*128;
          return {text:item.text,x:640,y:cy-21,width:90,height:42,on:item.on};
        });
        redraw();
      }
      surface.addEventListener('click',e=>{
        if(!e.isTrusted||e.button!==0)return;
        const x=e.clientX,y=e.clientY;
        const row=rows.find(r=>g.isPointInPath(track(r),x,y));
        if(!row)return;
        row.on=!row.on;
        history.push({x,y,text:row.text,trusted:e.isTrusted});
        redraw();
      });
      layout(['音乐设置','音效设置','画面设置'].map(text=>({text,on:false})));
      return {layout,read:()=>rows,events:()=>history,epoch:()=>version};
    });
    return {
      page,
      read:()=>owner.evaluate(api=>api.read()),
      events:()=>owner.evaluate(api=>api.events()),
      epoch:()=>owner.evaluate(api=>api.epoch()),
      layout:items=>owner.evaluate((api,items)=>api.layout(items),items),
      async close(){
        await browser.close();
        if(blocked)throw Error('unexpected-switch-request');
      }
    };
  }catch(error){
    await browser.close();
    throw error;
  }
}
module.exports={openSwitches};
