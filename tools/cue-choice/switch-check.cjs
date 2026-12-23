'use strict';
// Offline inspection of four owner-selected PNGs. The changed and restored
// frames teach appearances only. A/B labels have no built-in semantics.
const fs=require('node:fs'),path=require('node:path');
const {createHash}=require('node:crypto');
const {loadFile,cleanPlane}=require('./inspect.cjs');
const {createMacOCRWorker}=require('./macos/ocr-worker.cjs');
const {learnSwitchMap}=require('./switch-map.cjs');
const need=(ok,code)=>{if(!ok)throw Error(code);};
const escape=s=>s.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu,'�')
  .replace(/[&<>"']/g,s=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[s]);
const number=n=>String(n).padStart(2,'0');
const percent=(n,d)=>(100*n/d).toFixed(6)+'%';
function compose(frames,map,current,demo){
  const origin=map.origin,initial=map.initial.rows,rows=current.rows;
  const index=initial.findIndex(row=>row.x===origin.x&&row.y===origin.y);
  need(index>=0,'invalid-switch-demonstration');
  const now=rows.findIndex(row=>row.text===origin.text);
  const summary={sampleRow:index+1,currentRow:now<0?null:now+1,
    states:rows.map(row=>row.state),...map.stats()};
  const styles=[];
  function box(r,kind){
    const id='box'+styles.length;
    styles.push('.'+id+'{left:'+percent(r.x,map.width)+';top:'+percent(r.y,map.height)+
      ';width:'+percent(r.width,map.width)+';height:'+percent(r.height,map.height)+'}');
    return '<i aria-hidden="true" class="mark '+kind+' '+id+'"></i>';
  }
  const image=(i,alt,layer)=>'<div class="image"><img width="'+map.width+'" height="'+map.height+
    '" alt="'+alt+'" src="data:image/png;base64,'+frames[i].png.toString('base64')+'">'+layer+'</div>';
  const samples=['切换前','变化后','恢复后'].map((title,i)=>{
    const state=i===1?'B':'A';
    return '<figure><figcaption><b>'+number(i+1)+'　'+title+'</b><strong class="state '+state+'">'+state+
      '</strong></figcaption>'+image(i,title,box(origin.label,'caption')+box(origin,state))+'</figure>';
  }).join('');
  const records=rows.map((r,i)=>{
    const prior=initial.findIndex(row=>row.text===r.text);
    const previous=prior<0?'新文字':prior===i?'行号相同':'原第 '+(prior+1)+' 行';
    return '<tr'+(i===now?' class="origin"':'')+'><td>'+number(i+1)+'</td><th scope="row"><bdi>'+
      escape(r.text)+'</bdi><small>'+previous+'</small></th><td>'+r.confidence.toFixed(3)+
      '</td><td><strong class="state '+r.state+'">'+r.state+'</strong></td></tr>';
  }).join('');
  const counts=summary.states.filter(s=>s==='A').length;
  const tokens={
    SOURCE:demo?'合成画面 · 本机实测':'本机截图 · 仅供私下查看',
    NAME:escape(origin.text),ROW:summary.sampleRow,CONFIDENCE:origin.confidence.toFixed(3),
    NOW:now<0?'第四张图没有读到完全相同的标签。':
      '第四张图的第 '+(now+1)+' 行有同名标签，外观为 '+rows[now].state+'。',
    TOTAL:rows.length,A:counts,B:rows.length-counts,WIDTH:map.width,HEIGHT:map.height,
    CURRENT:image(3,'第四张图的当前画面',rows.map(r=>box(r.label,'caption')+box(r,r.state)).join('')),
    OCR:current.used?'第四张的标签像素和位置与先前一致，复用文字读数，重新检查每个外观。':
      '第四张已独立识字，按当前的文字与位置重新配对。',
    SAMPLES:samples,ROWS:records,BOXES:styles.join('\n')
  };
  const template=fs.readFileSync(path.join(__dirname,'templates','switch-check.template.html'),'utf8');
  // Hash the exact static stylesheet, including numeric overlay coordinates.
  // Never run a second template pass on text originating in an image.
  const style=template.split('<style>')[1].split('</style>')[0].replace('__BOXES__',tokens.BOXES);
  tokens.HASH=createHash('sha256').update(style.replace(/\r\n?/g,'\n')).digest('base64');
  const html=template.replace(/__([A-Z]+)__/g,(_,k)=>{
    need(Object.hasOwn(tokens,k),'invalid-switch-template');
    return tokens[k];
  });
  return {summary,html};
}
async function report(images,recognize,{demo=false}={}){
  need(Array.isArray(images)&&images.length===4,'invalid-switch-frame');
  const frames=images.map(raw=>{
    const image=cleanPlane(raw);
    need(image.width*image.height<=4194304,'invalid-switch-frame');
    return image;
  });
  const [before,changed,restored,current]=frames.map(f=>f.png);
  const map=await learnSwitchMap({before,changed,restored,recognize});
  try{return compose(frames,map,await map.read(current),demo);}
  finally{map.close();}
}
async function checkSwitches(a,b,c,d,out){
  need(process.platform==='darwin','mac-required');
  need(typeof out==='string'&&/\.html$/i.test(out)&&!fs.existsSync(out),'invalid-output');
  const images=[a,b,c,d].map(loadFile);
  const worker=createMacOCRWorker();
  try{
    const {summary,html}=await report(images,worker);
    fs.writeFileSync(out,html,{flag:'wx',mode:0o600});
    return summary;
  }finally{await worker.close();}
}
function explain(error){
  switch(error?.message){
    case 'mac-required':return '本机识字需要 macOS 和可用的 Swift 环境。';
    case 'invalid-output':return '请选择本机私有目录下尚不存在的 HTML 文件。';
    case 'switch-not-restored':return '第一张和第三张没有逐像素恢复一致。请核对截图范围、光标和动画。';
    case 'weak-switch-ocr':return '有文字识别分数低于 0.90。请使用清晰的原始 PNG。';
    case 'duplicate-switch-label':return '标签出现重名，无法区分。';
    case 'unsupported-switch-effect':case 'disconnected-switch-effect':case 'flat-switch-pattern':
      return '没有找到单处清晰的外观变化。请只切换一项，保持其他区域不变。';
    case 'switch-count-mismatch':case 'unaligned-switch-row':case 'unknown-switch-panel':
    case 'clipped-switch-panel':case 'switch-side-changed':
      return '画面无法逐行配对。请只保留纯色底上的标签和同款控件，四次截图范围保持一致。';
    default:return '未生成报告。请检查四张不透明 PNG、Swift 识字环境和新文件的写入权限。';
  }
}
if(require.main===module){
  const files=process.argv.slice(2);
  if(files.length!==5){
    console.error('Usage: node switch-check.cjs BEFORE.png CHANGED.png RESTORED.png CURRENT.png NEW.html');
    process.exitCode=1;
  }else checkSwitches(...files).then(result=>console.log(JSON.stringify(result))).catch(error=>{
    console.error(explain(error));process.exitCode=1;
  });
}
module.exports={checkSwitches,report};
