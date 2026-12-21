'use strict';

// Compare three independently supplied stills without input access. The
// first observation alone defines the inventory. Never choose an area by
// looking at the outcome, and never infer what either appearance means.
const {rgbPlane}=require('./sdk.cjs');
const {findRowPatterns}=require('./row-patterns.cjs');
const {loadFile,cleanPlane}=require('./inspect.cjs');

function compareRowChange({before,changed,restored,scan}={}){
  const frames=[before,changed,restored].map(bytes=>{
    if(!Buffer.isBuffer(bytes)||bytes.length>8388608)throw Error('bad-row-image');
    const image=rgbPlane(bytes);
    if(image.width*image.height>4194304)throw Error('row-image-too-large');
    return image;
  });
  const {width,height}=frames[0];
  if(frames.some(f=>f.width!==width||f.height!==height))throw Error('row-size-mismatch');
  const rows=findRowPatterns(before,scan);
  const [a,b,c]=frames.map(frame=>frame.pixels);
  const areas=[];
  const owner=new Uint16Array(width*height);
  for(const row of rows)for(const part of ['compact','track']){
    const r=row[part],id=areas.push({text:row.text,part});
    for(let y=r.y;y<r.y+r.height;y++)owner.fill(id,width*y+r.x,width*y+r.x+r.width);
  }
  const touched=new Set();
  let changedPixels=0,strong=0,residual=0,outside=0;
  for(let i=0,j=0;i<a.length;i+=3,j++){
    if(a[i]!==c[i]||a[i+1]!==c[i+1]||a[i+2]!==c[i+2])residual++;
    if(a[i]===b[i]&&a[i+1]===b[i+1]&&a[i+2]===b[i+2])continue;
    changedPixels++;
    if(!owner[j])outside++;
    else touched.add(owner[j]);
    if(Math.max(Math.abs(a[i]-b[i]),Math.abs(a[i+1]-b[i+1]),Math.abs(a[i+2]-b[i+2]))>=16)strong++;
  }
  const counts=Object.freeze({rows:rows.length,regions:touched.size,changedPixels,strong,outside,residual});
  const status=!rows.length?'no-layout':residual?'not-restored':!changedPixels?'no-change':
    outside?'outside':touched.size!==1?'multiple':strong<8?'weak':'single-region';
  const region=status==='single-region'?Object.freeze(areas[touched.values().next().value-1]):null;
  return Object.freeze({status,region,counts});
}
async function inspectRowChange(input){
  if(!Array.isArray(input)||input.length!==3)throw Error('need-three-frames');
  const [before,changed,restored]=input.map(loadFile);
  const {createMacOCRWorker}=require('./macos/ocr-worker.cjs');
  const worker=createMacOCRWorker();
  try{
    const scan=await worker(cleanPlane(before).png);
    return compareRowChange({before,changed,restored,scan});
  }finally{await worker.close();}
}
function describeRowChange({region,status,counts:c}){
  const summary={
    'no-layout':'第一张图里没有可核对的重复行。',
    'not-restored':'恢复后的图与原图仍有差异，无法确认恢复。',
    'no-change':'前两张画面相同，无法定位变化。',
    outside:'候选图形之外也有像素变化，无法归到单个图形。',
    multiple:'不止一个图形发生了变化。',
    weak:'变化太小，无法定位到单个图形。'
  };
  const label=region?.text.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu,'�').slice(0,64);
  const line=region?'「'+label+'」的'+(region.part==='compact'?'小框':'长条')+
    '发生变化，第三张图已恢复。':summary[status];
  return line+'\n\n共找到 '+c.rows+' 行。变化 '+c.changedPixels+' 像素，框外 '+c.outside+
    ' 像素，恢复后还差 '+c.residual+' 像素。\n\n只比较画面，没有判断开关含义或操作应用。';
}
if(require.main===module){
  const args=process.argv.slice(2);
  const human=args[0]==='--summary';
  if(human)args.shift();
  if(args.length!==3){
    console.error('Usage: node row-change.cjs [--summary] BEFORE.png CHANGED.png RESTORED.png');
    process.exitCode=1;
  }else inspectRowChange(args).then(result=>console.log(human?describeRowChange(result):JSON.stringify(result))).catch(()=>{
    console.error('请检查三张 PNG 的顺序、尺寸和本机 OCR 环境。');
    process.exitCode=1;
  });
}
module.exports={compareRowChange,inspectRowChange,describeRowChange};
