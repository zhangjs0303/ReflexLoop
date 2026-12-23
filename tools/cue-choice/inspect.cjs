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
async function render(raw,scan,isDemo=false,rowsOnly=false){
  return renderClean(cleanPlane(raw),scan,isDemo,rowsOnly);
}
// Crop for display AFTER reading the source. Never re-run OCR or infer
// stronger evidence by deleting competing labels from the original scan.
function cropRows(png,patterns){
  const boxes=patterns.flatMap(p=>[p.label,p.compact,p.track]);
  const x=Math.min(...boxes.map(b=>b.x)),y=Math.min(...boxes.map(b=>b.y));
  const width=Math.max(...boxes.map(b=>b.x+b.width))-x;
  const height=Math.max(...boxes.map(b=>b.y+b.height))-y;
  const image=rgbPlane(png),pixels=Buffer.alloc(3*width*height);
  for(let j=0;j<height;j++){
    const offset=3*((j+y)*image.width+x);
    image.pixels.copy(pixels,3*j*width,offset,offset+3*width);
  }
  const shift=b=>({...b,x:b.x-x,y:b.y-y});
  return {width,height,png:encodePlane({width,height,pixels}).png,
    patterns:patterns.map(p=>({...p,label:shift(p.label),compact:shift(p.compact),track:shift(p.track)}))};
}
async function renderClean({png,width,height},scan,isDemo,rowsOnly=false){
  check(typeof rowsOnly==='boolean');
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
  // These are visual hints for a human to compare. Keep them out of rects,
  // dry matching, switch-state interpretation and every input API.
  let patterns=[];
  if(!rects.length&&!switches){
    try{
      const rows=require('./row-patterns.cjs').findRowPatterns(png,{width,height,lines});
      if(Array.isArray(rows)&&rows.length>=3)patterns=rows;
    }catch{} // No row evidence. Preserve the original OCR report.
  }
  const paired=patterns.length>0;
  let displayLines=lines;
  if(rowsOnly){
    check(paired);
    const focused=cropRows(png,patterns);
    ({png,width,height,patterns}=focused);
    displayLines=patterns.map(p=>({...p.label,text:p.text,confidence:lines.find(l=>l.text===p.text).confidence}));
  }
  const low=lines.filter(l=>l.confidence<.9).length;
  const explanation=paired?
    ['仅找到重复布局','同一编号的小框和长条在同一行。图形能否操作、当前状态和操作效果都还需要核对。没有发出点击。']:
    switches?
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
  const fields={SOURCE:rowsOnly?'原图局部':isDemo?'合成示例':'本地图片',DISABLED:rects.length||paired?'':'disabled',PNG:png.toString('base64'),
    SIZE:width+' × '+height,LINES:markers(displayLines,'text'),
    RECTS:paired?markers(patterns.map(p=>p.compact),'rect compact')+markers(patterns.map(p=>p.track),'rect track'):markers(rects,'rect'),
    TITLE:paired?'文字两侧有哪些重复图形？':'读到了字，就知道能点哪里吗？',
    GUIDE:paired?'绿色标小框，蓝色标长条。同一行共用一个编号。切换到文字框可查看全部文字的独立编号。':'粉色编号标文字，绿色编号标矩形。框由图像计算得到。',
    N:paired?patterns.length:lines.length,NLABEL:paired?'重复布局的行数':'识别到的文字行',
    M:paired?patterns.length*2:rects.length,MLABEL:paired?'图形线索':'候选矩形',
    BOUND:paired?'未验证':matches?'通过':'未通过',CHECK:paired?'控件功能与状态':'文字与矩形对应',
    SUMMARY:explanation[0],DETAIL:explanation[1],
    INK:switches||paired?'':'checked',SHAPE:switches||paired?'checked':'',
    METHOD:rowsOnly?'先在整图读出 '+lines.length+' 行文字，再裁出重复区域供核对。':
      paired?'Apple Vision 读出文字，再按行查找两侧反复出现的图形。':
      switches?'Apple Vision 先读文字，再从文字框外的像素中找轨道和滑块。':'Apple Vision 读文字，另一路只看边缘和底色。',
    ROWS:patterns.map((p,i)=>'<div class="label pair"><span class="id">'+number(i)+'</span><strong><bdi>'+
      escape(p.text)+'</bdi></strong><small>'+(p.side==='left'?'左侧小框　右侧长条':'右侧小框　左侧长条')+'</small></div>').join(''),
    MORE:paired?'<details><summary>查看'+(rowsOnly?'所示':'全部')+' '+displayLines.length+' 行识别文字</summary>':'',END:paired?'</details>':'',
    RECORDS:displayLines.map((l,i)=>'<div class="label"><span class="id">'+number(i)+'</span><strong><bdi>'+
      escape(l.text)+'</bdi></strong><small>'+(switches?(sideOf(rects[i])==='left'?'滑块在左　':'滑块在右　'):'')+
      (l.confidence<.9?'低于门槛　':'')+
      l.confidence.toFixed(3)+'</small></div>').join('')||'<p>未读到可靠文字。</p>'};
  const html=fs.readFileSync(path.join(__dirname,'templates','inspect.html'),'utf8')
    .replace(/__([A-Z]+)__/g,(_,k)=>{check(Object.hasOwn(fields,k));return fields[k];});
  return {html,summary:{lines:lines.length,rectangles:rects.length,low,matched:matches,
    ...(paired?{patternRows:patterns.length,patternBoxes:patterns.length*2}:{}),
    ...(switches?{switches:rects.length}:{})}};
}
async function inspect(input,out,rowsOnly=false){
  check(process.platform==='darwin'&&typeof out==='string'&&/\.html$/i.test(out)&&!fs.existsSync(out));
  const demo=examples.has(input);
  const raw=demo?await sample(input):loadFile(input);
  const clean=cleanPlane(raw);
  const worker=createMacOCRWorker();
  try{
    const scan=await worker(clean.png);
    const {html,summary}=await renderClean(clean,scan,demo,rowsOnly);
    fs.writeFileSync(out,html,{flag:'wx',mode:0o600});
    return summary;
  }finally{await worker.close();}
}
if(require.main===module){
  const args=process.argv.slice(2);
  const rowsOnly=args[0]==='--rows-only';
  if(rowsOnly)args.shift();
  if(args.length!==2){
    console.error('Usage: node inspect.cjs [--rows-only] INPUT.png|--demo|--swapped|--chinese NEW.html');
    process.exitCode=1;
  }else inspect(...args,rowsOnly).then(s=>console.log(JSON.stringify(s))).catch(()=>{
    console.error(rowsOnly?'无法生成局部检查页。请检查输入、输出路径和本机 OCR 环境，并确认整图存在可报告的重复行。':
      '无法生成检查页。请检查本机 Swift 环境、PNG 格式和新输出路径。合成示例另需 Playwright 与 Chromium。');
    process.exitCode=1;
  });
}
module.exports={inspect,render,loadFile,cleanPlane};
