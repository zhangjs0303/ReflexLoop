'use strict';
// A local crop can corroborate a weak word. It never proposes new text,
// changes coordinates or selects between competing labels. Same OCR engine:
// this is a consistency test, not an independent correctness guarantee.
const {encodePlane}=require('./sdk.cjs');
async function corroborate(frame,line,ocr,code){
  const requireMatch=ok=>{if(!ok)throw Object.assign(new Error(code),{code});};
  const {text,x,y,width:w,height:h,confidence}=line;
  requireMatch(confidence>0&&w>=4&&h>=8&&h<=160&&w<=8*h);
  const pad=Math.ceil(h/2),width=w+2*pad,height=h+2*pad;
  requireMatch(x>=pad&&y>=pad&&x+w+pad<=frame.width&&y+h+pad<=frame.height);
  const pixels=Buffer.alloc(width*height*3);
  for(let j=0;j<height;j++){
    const i=3*((y-pad+j)*frame.width+x-pad);
    frame.pixels.copy(pixels,3*j*width,i,i+3*width);
  }
  const result=await ocr(encodePlane({width,height,pixels}).png);
  requireMatch(result?.width===width&&result.height===height&&Array.isArray(result.lines)&&result.lines.length===1);
  const a=result.lines[0];
  requireMatch(a?.text===text&&a.confidence===1&&
    [a.x,a.y,a.width,a.height].every(Number.isSafeInteger)&&a.x>=0&&a.y>=0&&
    a.width>0&&a.height>0&&a.x+a.width<=width&&a.y+a.height<=height);
  const intersection=Math.max(0,Math.min(a.x+a.width,pad+w)-Math.max(a.x,pad))*
    Math.max(0,Math.min(a.y+a.height,pad+h)-Math.max(a.y,pad));
  requireMatch(intersection>=.8*(a.width*a.height+w*h-intersection));
  return {...line,confidence:a.confidence};
}
module.exports={corroborate};
