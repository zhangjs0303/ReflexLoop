'use strict';
// Fixed policy for opt-in rasterization noise. This matcher never scans a
// caption, the rest of the window, an authorization token, or a completion
// value. No re-estimation of a reference from a tolerated frame.
function matchesInk(actual,ref,w,h){
  if(!Buffer.isBuffer(actual)||!Buffer.isBuffer(ref)||actual.length!==ref.length||
     !Number.isSafeInteger(w)||!Number.isSafeInteger(h)||w<1||h<1||w*h*3!==actual.length)return false;
  if(actual.equals(ref))return true;
  let differing=0;
  for(let i=0;i<ref.length;i+=3){
    const error=Math.max(Math.abs(ref[i]-actual[i]),Math.abs(ref[i+1]-actual[i+1]),Math.abs(ref[i+2]-actual[i+2]));
    if(!error)continue;
    if(error>16||++differing*16>w*h)return false;
    const x=(i/3)%w,y=Math.floor(i/3/w);
    // Every unequal pixel must touch a high-contrast edge of the
    // original artwork. Compute allowable shifts using the ORIGINAL
    // channel ranges, never an incoming image. A flat channel admits only
    // a single quantization level. Reject a color change against the edge.
    if(x===0||x===w-1||y===0||y===h-1)return false;
    let peak=0,consistent=false;
    const shifts=[0,1,2].map(c=>actual[i+c]-ref[i+c]);
    for(let c=0;c<3;c++){
      let low=255,high=0;
      for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
        const v=ref[i+3*(dy*w+dx)+c];
        low=Math.min(low,v);high=Math.max(high,v);
      }
      peak=Math.max(peak,high-low);
      if(Math.abs(shifts[c])>1+Math.floor((high-low)/16))return false;
    }
    if(peak<48)return false;
    // Antialiasing changes the mix of neighbouring colours. The observed
    // shift must follow one edge vector to within two quantization levels.
    for(let dy=-1;dy<=1&&!consistent;dy++)for(let dx=-1;dx<=1&&!consistent;dx++){
      const j=i+3*(dy*w+dx);
      const dir=[0,1,2].map(c=>ref[j+c]-ref[i+c]);
      const denom=dir.reduce((s,v)=>s+v*v,0);
      if(denom<48*48)continue;
      const step=dir.reduce((s,v,c)=>s+v*shifts[c],0)/denom;
      consistent=dir.every((v,c)=>Math.abs(v*step-shifts[c])<=2);
    }
    if(!consistent)return false;
  }
  return true;
}
// Pick a low-variation scan line from the learned bitmap for fast search.
// An exact line is still required. A noisy entire bitmap abstains.
function anchorRow(ref,w,h){
  let best=h>>1,score=Infinity;
  for(let y=2;y<h-2;y++){
    let energy=0;
    for(let k=3*(y*w+1);k<3*(y+1)*w;k++)energy+=Math.abs(ref[k]-ref[k-3]);
    if(energy<score){best=y;score=energy;}
  }
  return best;
}
module.exports={matchesInk,anchorRow};
