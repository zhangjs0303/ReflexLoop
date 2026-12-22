'use strict';
// Reground a verified mark on a different surface in the same authorization
// domain. No row spacing, rails, row count, previous captions or target
// name enter the search. All proposed labels and areas still need approval.
const {encodePlane}=require('./sdk.cjs');
const {matchesInk,anchorRow}=require('./mark-match.cjs');
const {isWebMarkLabels}=require('./web-mark-labels.cjs');
const {textKey}=require('./switch-map.cjs');
const need=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
const overlap=(a,b)=>a.x<b.x+b.width&&b.x<a.x+a.width&&a.y<b.y+b.height&&b.y<a.y+a.height;
function search(image,shape){
  const {width:w,height:h,dx,dy,outerW,outerH,first,second}=shape;
  const {width,height,pixels}=image;
  need(w>=8&&h>=8&&w*h<=65536,'mark-transfer-size');
  const found=[];
  let hits=0,budget=64*1024*1024;
  for(const t of [first,second]){
    const middle=shape.edgeTolerance?anchorRow(t,w,h):h>>1;
    const key=t.subarray(3*w*middle,3*w*(middle+1));
    for(let pos=pixels.indexOf(key);pos>=0;pos=pixels.indexOf(key,pos+1)){
      need(++hits<=8192,'mark-transfer-budget');
      if(pos%3)continue;
      const x=(pos/3)%width,y=Math.floor(pos/(3*width))-middle;
      if(x+w>width||y<0||y+h>height)continue;
      budget-=w*h*3;
      need(budget>=0,'mark-transfer-budget');
      // Strict mode requires the exact centre cross. Include
      // the border. A 2 px fringe admits at most 10% differing pixels.
      let changed=0,bad=false;
      for(let j=0;j<h&&!bad;j++)for(let i=0;i<w;i++){
        const k=3*(j*w+i),m=3*((y+j)*width+x+i);
        if(t[k]===pixels[m]&&t[k+1]===pixels[m+1]&&t[k+2]===pixels[m+2])continue;
        if(i===(w>>1)||Math.min(i,j,w-1-i,h-1-j)>=2||++changed*10>w*h){bad=true;break;}
      }
      if(bad&&shape.edgeTolerance){
        const patch=Buffer.alloc(3*w*h);
        for(let row=0;row<h;row++){
          const k=3*((row+y)*width+x);
          pixels.copy(patch,row*w*3,k,k+3*w);
        }
        bad=!matchesInk(patch,t,w,h);
      }
      if(bad)continue;
      const r=Object.freeze({x:x-dx,y:y-dy,width:outerW,height:outerH});
      need(r.x>=2&&r.y>=2&&r.x+outerW+2<=width&&r.y+outerH+2<=height,'mark-transfer-clipped');
      need(found.length<16&&!found.some(b=>overlap(r,b)),'mark-transfer-ambiguous');
      found.push(r);
    }
  }
  need(found.length>=2,'mark-transfer-missing');
  return found.sort((a,b)=>a.y-b.y||a.x-b.x);
}
function relation(r,l){
  const ax=Math.abs(r.x+r.width/2-l.x-l.width/2);
  const ay=Math.abs(r.y+r.height/2-l.y-l.height/2);
  if(ay<=.42*r.height&&ax<=(r.width+l.width)/2+1.5*r.width)
    return l.x<r.x?'left':'right';
  if(ax<=.45*Math.max(r.width,l.width)&&ay<=(r.height+l.height)/2+1.15*r.height)
    return l.y<r.y?'above':'below';
}
async function bind(scan,boxes,width,height,witness){
  need(scan?.width===width&&scan?.height===height&&Array.isArray(scan.lines)&&scan.lines.length<=512,'bad-transfer-ocr');
  const counts=new Map();
  const lines=Array.from(scan.lines,l=>{
    const {text,x,y,width:w,height:h,confidence}=l;
    const key=textKey(text);
    need([x,y,w,h].every(Number.isSafeInteger)&&x>=0&&y>=0&&w>=1&&h>=1&&
      x+w<=width&&y+h<=height&&Number.isFinite(confidence)&&confidence>=0&&confidence<=1,'bad-transfer-ocr');
    counts.set(key,1+(counts.get(key)||0));
    const label=Object.freeze({x,y,width:w,height:h});
    need(!boxes.some(b=>overlap(b,label)),'mark-transfer-occluded');
    return {key,text,label,confidence};
  });
  // Require a single consistent orientation and a one-to-one assignment.
  // Even low-confidence competitors must be considered.
  const possible=[];
  for(const side of ['left','right','above','below']){
    const seen=new Set(),rows=[];
    for(const r of boxes){
      const options=lines.filter(l=>relation(r,l.label)===side);
      if(options.length!==1)break;
      const {text,key,label,confidence}=options[0];
      if(counts.get(key)!==1||seen.has(key)||lines.some(o=>o!==options[0]&&overlap(o.label,label)))break;
      seen.add(key);rows.push({text,label,confidence,...r});
    }
    if(rows.length===boxes.length)possible.push(rows);
  }
  need(possible.length===1,'mark-transfer-labels');
  const weak=possible[0].filter(r=>r.confidence<.9);
  need(!weak.length||witness&&weak.length<=4,'mark-transfer-labels');
  for(const {text,label,confidence} of weak)await witness({text,confidence,...label});
  return Object.freeze(possible[0].map(({confidence,...r})=>Object.freeze(r)));
}
async function discover({image,shape,recognize,guard,signal}){
  guard();
  const boxes=search(image,shape);
  // A separate OCR copy avoids reading the learned mark as a letter.
  // Actual state matching and verification always use the original.
  const {width,height}=image,pixels=Buffer.from(image.pixels);
  // A DOM reader checks the entire original raster against the live page.
  if(!isWebMarkLabels(recognize))for(const r of boxes){
    const i=3*((r.y-1)*width+r.x-1);
    const fill=Buffer.from(pixels.subarray(i,i+3));
    for(let y=r.y;y<r.y+r.height;y++){
      const left=3*(y*width+r.x);
      pixels.fill(fill,left,left+3*r.width);
    }
  }
  const clean=encodePlane({width,height,pixels}).png;
  need(clean.length<=8388608,'mark-transfer-size');
  const png=Buffer.from(clean);
  guard();
  const scan=await recognize(png,{signal});
  guard();
  need(png.equals(clean),'switch-frame-changed');
  const witness=require('./pixel-labels.cjs').isPixelLabels(recognize)?
    line=>require('./label-witness.cjs').corroborate({width,height,pixels},line,async crop=>{
      guard();const reply=await recognize(crop,{signal});guard();return reply;
    },'mark-transfer-labels'):null;
  return bind(scan,boxes,width,height,witness);
}
module.exports={discover};
