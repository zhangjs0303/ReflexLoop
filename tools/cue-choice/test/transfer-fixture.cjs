'use strict';
// Computer Use test double. Only the isolated owner knows the layout and
// state. Real PNG, OCR and browser input are separately replayed on macOS.
const fs=require('node:fs'),path=require('node:path');
const {EventEmitter}=require('node:events');
const {rgbPlane,encodePlane,createPixelPage}=require('../sdk.cjs');
const {createSwitchPilot}=require('../switch-pilot.cjs');
const html=fs.readFileSync(path.join(__dirname,'../samples/transfer.html'),'utf8').replace(/\r\n/g,'\n');
const trace=JSON.parse(html.split('const {steps,pictures}=')[1].split(';\n')[0]);
const image=i=>Buffer.from(trace.pictures[i],'base64');
const specs={
  A:['BASS','LEAD','TONE','WAVE'].map((text,i)=>[text,90,142+108*i,139,122+108*i]),
  B:['SOLO','ECHO','MUTE'].map((text,i)=>[text,637,179+132*i,447,159+132*i]),
  C:['CYAN','GOLD','PINK','LIME'].map((text,i)=>[text,117+222*i,250,57+222*i,322])
};
function edit(png,x,y,side=1){
  const a=rgbPlane(png);
  for(let j=y;j<y+side;j++)for(let k=x;k<x+side;k++)a.pixels[3*(j*a.width+k)]^=side===1?1:255;
  return encodePlane(a).png;
}
function setup(t,config={}){
  const tokens={A:'east',B:'south',C:'north'};
  const s={png:image(0),epoch:1,account:'tenant',key:tokens.A,view:'A',clicks:[],reads:0,grants:0,scans:0,captures:0};
  const page=new EventEmitter(),main={};
  page.viewportSize=()=>({width:900,height:570});page.isClosed=()=>false;page.mainFrame=()=>main;
  page.screenshot=async()=>{s.captures++;s.onCapture?.();return Buffer.from(s.png);};
  page.mouse={click:async(x,y)=>{
    s.clicks.push([x,y]);
    if(!specs[s.view].some(row=>row[1]===x&&row[2]===y))throw Error('bad-click');
    const a=rgbPlane(s.png),off=rgbPlane(image(0)),on=rgbPlane(image(1));
    const sign=a.pixels[3*(900*y+x)+1]>200?-1:1;
    for(let v=-11;v<11;v++)for(let j=0;j<66;j++){
      const f=3*((142+v)*900+79)+j;
      a.pixels[3*((y+v)*900+x-11)+j]+=sign*(on.pixels[f]-off.pixels[f]);
    }
    s.png=encodePlane(a).png;s.epoch++;
    s.after?.();
  }};
  const host=createPixelPage({page,context:'transfer-test',reversibleSurface:true,recurringPaint:config.ownerEpoch===true,
    authority:()=>s.account,authorize:()=>String(s.epoch)});
  function show(i,key){
    const step=trace.steps[i];
    s.view=step.surface;s.key=key??tokens[s.view];s.png=image(step.before);s.epoch++;
  }
  const options={host,pairedMarks:true,surfaceKey:()=>s.key,
    recognize(){
      s.scans++;
      const scan={width:900,height:570,lines:specs[s.view].map(([text,,,x,y])=>({
        text,x,y,width:s.view==="A"?128:120,height:40,confidence:1}))};
      s.onScan?.(scan.lines);
      return scan;
    },
    permit({surface,inventory,action,operation}){
      s.grants++;
      const rows=specs[s.view],valid=inventory?.length===rows.length&&rows.every(([text,x,y],i)=>
        inventory[i].text===text&&inventory[i].x===x-26&&inventory[i].y===y-26&&
        inventory[i].width===52&&inventory[i].height===52&&!Object.hasOwn(inventory[i],'state'));
      const grant={allowed:valid&&(!action||rows.some(([,x,y])=>action.x===x&&action.y===y)),
        uniformPolarity:true,verifiedMarks:valid,sameMarkFamily:true,...(operation?{allowObservation:true}:{})};
      s.onGrant?.(grant,surface);
      return grant;
    },
    readState({png,text}){
      s.reads++;
      const row=specs[s.view].find(r=>r[0]===text);
      const on=rgbPlane(png).pixels[3*(row[2]*900+row[1])+1]>200;
      return {op:'observed',text,on};
    }};
  const pilot=config.build?config.build(options,s):createSwitchPilot(options);
  t.after(()=>{pilot.close();host.close();});
  const request=(text,on,extra={})=>pilot.run({text,on,allowLocal:true,...extra});
  const run=(i,extra)=>request(trace.steps[i].text,trace.steps[i].on,extra);
  const teach=async(n=3)=>{
    for(let i=0;i<n;i++){
      const r=await run(i);
      if(r.stage!==['observed','shadow','active'][i])throw Error(JSON.stringify(r));
    }
  };
  return {s,host,pilot,request,run,show,teach};
}
module.exports={trace,html,image,setup,edit};
