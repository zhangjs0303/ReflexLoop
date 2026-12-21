'use strict';
// Both planes are already decoded, owned, and the same size. Only the
// chosen control may change. Hash the entire resulting tile in tile order
// so moving it never reuses a location and never relaxes effect checking.
const {createHash}=require('node:crypto');
function checkedEffect(before,after,{x,y,width,height}){
  const fail=()=>{throw Object.assign(Error('variant-effect-invalid'),{code:'variant-effect-invalid'});};
  const a=before.pixels,b=after.pixels,hash=createHash('sha256');
  let start=0,strong=0;
  for(let row=y;row<y+height;row++){
    const left=3*(row*before.width+x),end=left+width*3;
    if(!a.subarray(start,left).equals(b.subarray(start,left)))fail();
    for(let i=left;i<end;i+=3)
      if(Math.max(Math.abs(a[i]-b[i]),Math.abs(a[i+1]-b[i+1]),Math.abs(a[i+2]-b[i+2]))>=16)strong++;
    hash.update(b.subarray(left,end));
    start=end;
  }
  if(!a.subarray(start).equals(b.subarray(start))||strong<8)fail();
  return hash.digest('hex');
}
module.exports={checkedEffect};
