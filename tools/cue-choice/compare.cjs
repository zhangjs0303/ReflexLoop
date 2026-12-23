'use strict';
// Read-only. A fixture, or two PNG files explicitly selected by their owner.
// The second OCR pass is withheld from the matcher and used only for review.
const fs=require('node:fs'),path=require('node:path');
const {loadFile,cleanPlane}=require('./inspect.cjs');
const {createMacOCRWorker}=require('./macos/ocr-worker.cjs');
const fail=ok=>{if(!ok)throw Error('invalid-comparison');};
const number=i=>String(i+1).padStart(2,'0');
const escape=s=>s.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu,'�')
  .replace(/[&<>"']/g,s=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[s]);
function sorted(frame,scan){
  fail(scan?.width===frame.width&&scan?.height===frame.height&&Array.isArray(scan.lines)&&scan.lines.length<=512);
  const lines=scan.lines.map(l=>{
    fail(l&&typeof l.text==='string'&&l.text.length>0&&l.text.length<=2048&&
      Number.isFinite(l.confidence)&&l.confidence>=0&&l.confidence<=1&&
      [l.x,l.y,l.width,l.height].every(Number.isSafeInteger)&&l.x>=0&&l.y>=0&&
      l.width>0&&l.height>0&&l.x+l.width<=scan.width&&l.y+l.height<=scan.height);
    return {...l};
  });
  return {width:scan.width,height:scan.height,lines:lines.sort((a,b)=>a.y-b.y||a.x-b.x)};
}

// Keep this OCR comparison out of the search. Reject multiple readings of
// the same name, including confusables under compatibility normalization.
const normalized=s=>s.normalize('NFKC').trim().replace(/\s+/gu,' ');
function review(first,predictions,second){
  fail(predictions.length===first.lines.length);
  const labels=second.lines.map(l=>normalized(l.text));
  const matched=new Set();
  const result=predictions.map(({index,status,before,after},i)=>{
    fail(i===index);
    const line=first.lines[i];
    if(!after)return {index,status,before,after,confirmed:false};
    const key=normalized(line.text);
    const positions=[];
    for(const [j,l] of second.lines.entries()){
      if(l.x<after.x+after.width&&l.y<after.y+after.height&&
         after.x<l.x+l.width&&after.y<l.y+l.height)positions.push(j);
    }
    const j=positions[0],other=second.lines[j];
    const confirmed=positions.length===1&&!!key&&other.text===line.text&&other.confidence>=.9&&
      labels.filter(s=>s===key).length===1&&other.x>=after.x&&other.y>=after.y&&
      other.x+other.width<=after.x+after.width&&other.y+other.height<=after.y+after.height;
    if(confirmed)matched.add(j);
    return {index,status,before,after,confirmed};
  });
  const independent=second.lines.map((_,j)=>j).filter(j=>!matched.has(j));
  return {result,independent};
}
const stateNames={weak:'证据不足',budget:'超出检查预算',missing:'未找到相同图块',ambiguous:'不止一处或无法区分',
  fixed:'留在原位',moved:'换了位置'};
function compose(frames,first,predictions,second,demo){
  const {result,independent}=review(first,predictions,second);
  const overlays=[[],[]],verify=[[],[]],rows=[];
  const pct=n=>(100*n).toFixed(6)+'%';
  function mark(dest,side,box,name,kind){
    const f=frames[side];
    const {x,y,width:w,height:h}=box;
    fail([x,y,w,h].every(Number.isSafeInteger)&&x>=0&&y>=0&&w>0&&h>0&&x+w<=f.width&&y+h<=f.height);
    dest[side].push('<span class="box '+kind+'" style="left:'+pct(x/f.width)+';top:'+pct(y/f.height)+
      ';width:'+pct(w/f.width)+';height:'+pct(h/f.height)+'"><i class="'+(x/f.width<.09?'in':'out')+'">'+name+'</i></span>');
  }
  let fixed=0,moved=0,unconfirmed=0;
  for(const r of result){
    const old=first.lines[r.index],id=number(r.index);
    fail(Object.hasOwn(stateNames,r.status));
    const kind=r.confirmed?r.status:'unknown';
    if(r.confirmed){if(r.status==='fixed')fixed++;else moved++;}
    else if(r.after)unconfirmed++;
    mark(overlays,0,r.before||old,id,kind);
    if(r.after)mark(overlays,1,r.after,id,kind);
    const verdict=r.after&&!r.confirmed?'像素命中，读字未确认':stateNames[r.status];
    const shift=r.after?[r.after.x-r.before.x,r.after.y-r.before.y]:null;
    const displacement=shift?shift.map(n=>n>0?'+'+n:String(n)).join(', '):'—';
    rows.push('<div class="entry '+kind+'"><b>'+id+'</b><bdi>'+escape(old.text)+'</bdi><span>'+
      verdict+'</span><code>'+displacement+'</code></div>');
  }
  [first,second].forEach((s,side)=>s.lines.forEach((l,i)=>mark(verify,side,l,(side?'B':'A')+number(i),
    l.confidence<.9?'unknown':'fixed')));
  const fresh=independent.map(i=>{
    const l=second.lines[i];
    return '<div class="entry unknown"><b>B'+number(i)+'</b><bdi>'+escape(l.text)+
      '</bdi><span>'+(l.confidence<.9?'低分文字':'需另行确认')+'</span><code>'+l.confidence.toFixed(3)+'</code></div>';
  });
  const summary={first:result.length,second:second.lines.length,fixed,moved,unconfirmed,unpaired:independent.length};
  function picture(frame,i){
    return '<figure><figcaption><b>'+(i?'B　后来':'A　之前')+'</b><span>'+frame.width+' × '+frame.height+
      '</span></figcaption><div class="image"><img src="data:image/png;base64,'+frame.png.toString('base64')+
      '" alt="'+(i?'后一张':'前一张')+'截图"><div class="guess" aria-hidden="true">'+overlays[i].join('')+
      '</div><div class="read" aria-hidden="true">'+verify[i].join('')+'</div></div></figure>';
  }
  const tokens={
    SOURCE:demo?'合成界面 · 本机实测':'本地图片 · 不上传',
    TOTAL:result.length,COUNT:fixed+moved,FIXED:fixed,MOVED:moved,UNCLEAR:result.length-fixed-moved,
    IMAGES:frames.map(picture).join(''),ROWS:rows.join('')||'<p>第一张图没有读到文字，无法提出候选。</p>',
    EXTRA:fresh.join('')||'<p>没有额外的文字行需要核对。</p>'
  };
  const html=fs.readFileSync(path.join(__dirname,'templates','compare.html'),'utf8')
    .replace(/__([A-Z]+)__/g,(_,key)=>{fail(Object.hasOwn(tokens,key));return tokens[key];});
  return {summary,html};
}
async function demoPair(){
  const {chromium}=require('playwright');
  const browser=await chromium.launch({headless:true,args:['--disable-gpu','--disable-background-networking']});
  try{
    const page=await browser.newPage({offline:true,serviceWorkers:'block',javaScriptEnabled:false,
      deviceScaleFactor:1,viewport:{width:740,height:500}});
    await page.route('**/*',route=>route.abort());
    const screens=[];
    for(const [index,words] of [['音乐设置','音效设置','画面设置','消息通知'],
      ['画面设置','音效设置','音乐设置','返回大厅']].entries()){
      await page.setContent('<!doctype html><meta charset="utf-8"><style>body{background:#191b1c;margin:0}'+
        'section{position:absolute;width:16px;height:500px;left:'+(index?724:0)+'px;background:#bafa3e}'+
        'div{position:absolute;left:70px;width:600px;height:96px;color:#111;background:#f2f2ee;'+
        'text-align:center;font:bold 48px/96px Arial,sans-serif}</style><section></section>'+
        words.map((s,j)=>'<div style="top:'+(28+116*j)+'px">'+s+'</div>').join(''));
      screens.push(await page.screenshot({type:'png',scale:'css'}));
    }
    return screens;
  }finally{await browser.close();}
}
async function compare(before,after,out){
  fail(process.platform==='darwin'&&typeof out==='string'&&/\.html$/i.test(out)&&!fs.existsSync(out));
  const demo=before==='--demo'&&after===null;
  const images=demo?await demoPair():[loadFile(before),loadFile(after)];
  const frames=images.map(cleanPlane);
  const {findTextAnchors}=require('./anchors.cjs');
  const worker=createMacOCRWorker();
  try{
    const first=sorted(frames[0],await worker(frames[0].png));
    const predicted=findTextAnchors(frames[0].png,first,frames[1].png);
    const second=sorted(frames[1],await worker(frames[1].png));
    const {summary,html}=compose(frames,first,predicted,second,demo);
    fs.writeFileSync(out,html,{flag:'wx',mode:0o600});
    return summary;
  }finally{await worker.close();}
}
if(require.main===module){
  const args=process.argv.slice(2);
  if(args.length===2&&args[0]==='--demo')args.splice(1,0,null);
  if(args.length!==3){
    console.error('Usage: node compare.cjs BEFORE.png AFTER.png NEW.html | --demo NEW.html');
    process.exitCode=1;
  }else compare(...args).then(s=>console.log(JSON.stringify(s))).catch(()=>{
    console.error('无法对照。请确认 Mac 的 Swift 环境、两张不透明 PNG 和新 HTML 路径。合成示例另需 Playwright。');
    process.exitCode=1;
  });
}
module.exports={compare,review,demoPair};
