'use strict';
const {deflateSync}=require('node:zlib');
const magic=Buffer.from('89504e470d0a1a0a','hex');
function chunk(type,payload=Buffer.alloc(0)) {
  const out=Buffer.alloc(12+payload.length);
  out.writeUInt32BE(payload.length);
  out.write(type,4);
  payload.copy(out,8);
  let sum=0xffffffff;
  for (const ch of out.subarray(4,-4)) {
    sum^=ch;
    for(let bit=0;bit<8;bit++) sum=(sum>>>1)^(sum&1?0xedb88320:0);
  }
  out.writeUInt32BE(~sum>>>0,out.length-4);
  return out;
}
function header(w,h,c=3) {
  const body=Buffer.alloc(13);
  body.writeUInt32BE(w);body.writeUInt32BE(h,4);
  body[8]=8;body[9]=c===3?2:6;
  return chunk('IHDR',body);
}
const end=chunk('IEND');
function predict(filter,left,above,diag) {
  if (filter<4) return [0,left,above,Math.floor((left+above)/2)][filter];
  const score=v=>Math.abs(left+above-diag-v);
  return [left,above,diag].sort((a,b)=>score(a)-score(b))[0];
}
function image(w,h,sample,{channels=3,extra=[]}={}) {
  const bytes=[];
  let prior=[];
  for(let y=0;y<h;y++) {
    const filter=y%5,row=[];
    for(let x=0;x<w;x++) {
      const rgb=sample(x,y);
      row.push(...rgb.slice(0,3));
      if(channels===4)row.push(rgb[3]??255);
    }
    bytes.push(filter,...row.map((v,j)=>v-predict(filter,row[j-channels]??0,prior[j]??0,prior[j-channels]??0)));
    prior=row;
  }
  const z=deflateSync(Buffer.from(bytes));
  return Buffer.concat([magic,header(w,h,channels),...extra,chunk('IDAT',z.subarray(0,6)),
    chunk('IDAT',z.subarray(6)),end]);
}
module.exports={magic,chunk,header,end,image};
