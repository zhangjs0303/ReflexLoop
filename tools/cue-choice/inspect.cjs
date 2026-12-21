'use strict';
// Offline, read-only PNG inspection. Input is either an explicit local file
// or a generated fixture. There is no desktop capture or input capability.
const fs=require('node:fs');
const path=require('node:path');
const {rgbPlane,encodePlane,createOCRTargets}=require('./sdk.cjs');
const {proposeRectangles}=require('./rectangles.cjs');
const {discoverSwitches,sideOf}=require('./switch-geometry.cjs');
const {createMacOCRWorker}=require('./macos/ocr-worker.cjs');
function check(ok){if(!ok)throw Error('invalid-inspection');}
const examples=new Map([['--demo',['ORANGE','GREEN']],['--swapped',['GREEN','ORANGE']],
  ['--chinese',['音乐设置','音效设置']]]);
async function sample(mode){
  check(examples.has(mode));
  const {chromium}=require('playwright');
  const browser=await chromium.launch({headless:true,args:['--disable-gpu','--disable-background-networking']});
  try{
    const page=await browser.newPage({offline:true,serviceWorkers:'block',javaScriptEnabled:false,
      acceptDownloads:false,deviceScaleFactor:1,viewport:{width:640,height:344}});
    await page.route('**/*',route=>route.abort());
    await page.setContent('<!doctype html><meta charset="utf-8"><style>body{margin:0;background:white}'+
      'button{display:block;border:0;padding:0;margin:0;position:absolute;appearance:none;'+
      'background:#efefef;color:black;text-align:center;font:bold 64px/128px Arial,sans-serif}</style>'+
      examples.get(mode).map((word,i)=>'<button type="button" style="left:40px;top:'+(24+168*i)+
        'px;width:560px;height:128px">'+word+'</button>').join(''));
    return await page.screenshot({type:'png',scale:'css'});
  }finally{await browser.close();}
}
function loadFile(input){
  check(typeof input==='string'&&/\.png$/i.test(input));
  const file=fs.openSync(input,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{
    const st=fs.fstatSync(file);
    check(st.isFile()&&st.size>=45&&st.size<=8388608);
    const buf=Buffer.alloc(st.size);
    let off=0;
    while(off<buf.length){
      const n=fs.readSync(file,buf,off,buf.length-off,null);
      check(n>0);off+=n;
    }
    check(fs.fstatSync(file).size===buf.length);
    return buf;
  }finally{fs.closeSync(file);}
}
const escape=text=>text.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu,'�')
  .replace(/[&<>"']/g,s=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[s]);
const number=i=>String(i+1).padStart(2,'0');
function cleanPlane(raw){
  const plane=encodePlane(rgbPlane(raw));
  check(plane.png.length<=8388608);
  return plane;
}
async function render(raw,scan,isDemo=false){
  return renderClean(cleanPlane(raw),scan,isDemo);
}
async function renderClean({png,width,height},scan,isDemo){
  check(scan.width===width&&scan.height===height&&Array.isArray(scan.lines)&&scan.lines.length<=512);
  let rects=proposeRectangles(png)||[];
  const lines=scan.lines.map(l=>{
    check(l&&[l.x,l.y,l.width,l.height].every(Number.isSafeInteger)&&l.x>=0&&l.y>=0&&
      l.width>=1&&l.height>=1&&l.x+l.width<=width&&l.y+l.height<=height&&
      typeof l.text==='string'&&l.text.length>0&&l.text.length<=2048&&
      Number.isFinite(l.confidence)&&l.confidence>=0&&l.confidence<=1);
    return {...l};
  }).sort((a,b)=>a.y-b.y||a.x-b.x);
  let matches=false;
  if(rects.length&&lines.length===rects.length){
    // Dry check only. Proposed regions never go to a live router.
    const dry=createOCRTargets({regions:()=>rects,recognize:()=>({width,height,lines})});
    try{matches=(await dry({png,width,height,version:1})).length===rects.length;}catch{}
  }
  let switches=false;
  if(!rects.length){
    try{
      rects=discoverSwitches(png,{width,height,lines});
      switches=matches=true;
    }catch{} // The text report remains useful when there is no reliable panel.
  }
  const low=lines.filter(l=>l.confidence<.9).length;
  const explanation=switches?
    ['标签与滑块逐行对应','每一行都找到一个同款开关。左右只表示滑块位置，不能据此判断功能是否开启。没有发出点击。']:
    matches?
    ['文字与矩形能对应','每个矩形内都有一个不同的文字标签，识别分数均达到 0.90。仍需应用确认哪些控件可用，以及操作是否达成目标。']:
    !rects.length?['没有可靠的矩形布局','这里仅展示识别到的文字。复杂背景、附加图标、圆角或不完整的边界都可能让几何检查停下。']:
    low?['有低分文字，整组未通过','有 '+low+' 行文字低于 0.90 门槛。保留原始读数，不把这些矩形交给执行器。']:
    ['矩形和文字未能一一对应','可能存在漏读、重名、标签跨界或额外文字。没有获得可用的对应关系。'];
  const pct=n=>Number((100*n).toFixed(5))+'%';
  const markers=(items,kind)=>items.map((b,i)=>
    '<span aria-hidden="true" class="box '+kind+'" style="left:'+pct(b.x/width)+';top:'+pct(b.y/height)+
    ';width:'+pct(b.width/width)+';height:'+pct(b.height/height)+'"><i>'+number(i)+'</i></span>').join('');
  const fields={SOURCE:isDemo?'合成示例':'本地图片',DISABLED:rects.length?'':'disabled',PNG:png.toString('base64'),
    SIZE:width+' × '+height,LINES:markers(lines,'text'),RECTS:markers(rects,'rect'),
    N:lines.length,M:rects.length,BOUND:matches?'通过':'未通过',SUMMARY:explanation[0],DETAIL:explanation[1],
    INK:switches?'':'checked',SHAPE:switches?'checked':'',
    METHOD:switches?'Apple Vision 先读文字，再从文字框外的像素中找轨道和滑块。':'Apple Vision 读文字，另一路只看边缘和底色。',
    RECORDS:lines.map((l,i)=>'<div class="label"><span class="id">'+number(i)+'</span><strong><bdi>'+
      escape(l.text)+'</bdi></strong><small>'+(switches?(sideOf(rects[i])==='left'?'滑块在左　':'滑块在右　'):'')+
      (l.confidence<.9?'低于门槛　':'')+
      l.confidence.toFixed(3)+'</small></div>').join('')||'<p>未读到可靠文字。</p>'};
  const html=fs.readFileSync(path.join(__dirname,'inspect.html'),'utf8')
    .replace(/__([A-Z]+)__/g,(_,k)=>{check(Object.hasOwn(fields,k));return fields[k];});
  return {html,summary:{lines:lines.length,rectangles:rects.length,low,matched:matches,
    ...(switches?{switches:rects.length}:{})}};
}
async function inspect(input,out){
  check(process.platform==='darwin'&&typeof out==='string'&&/\.html$/i.test(out)&&!fs.existsSync(out));
  const demo=examples.has(input);
  const raw=demo?await sample(input):loadFile(input);
  const clean=cleanPlane(raw);
  const worker=createMacOCRWorker();
  try{
    const scan=await worker(clean.png);
    const {html,summary}=await renderClean(clean,scan,demo);
    fs.writeFileSync(out,html,{flag:'wx',mode:0o600});
    return summary;
  }finally{await worker.close();}
}
if(require.main===module){
  if(process.argv.length!==4){
    console.error('Usage: node inspect.cjs INPUT.png|--demo|--swapped|--chinese NEW.html');
    process.exitCode=1;
  }else inspect(...process.argv.slice(2)).then(s=>console.log(JSON.stringify(s))).catch(()=>{
    console.error('无法生成检查页。请检查本机 Swift 环境、PNG 格式和新输出路径。合成示例另需 Playwright 与 Chromium。');
    process.exitCode=1;
  });
}
module.exports={inspect,render,loadFile,cleanPlane};
