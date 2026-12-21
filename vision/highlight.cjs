'use strict';
// Read-only. No target name, predicted button, application state or previous
// click enters this receipt. It decodes the exact image given to the OCR.
const zlib = require('node:zlib');
const need = (ok, code='bad-png') => {
  if (!ok) throw Object.assign(new Error(code), {code});
};
const limit = 8 * 1024 * 1024;
const signature = Buffer.from('89504e470d0a1a0a', 'hex');
// Node 20 does not provide zlib.crc32.
const table = Uint32Array.from({length:256}, (_, n) => {
  for (let i=0;i<8;i++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1;
  return n;
});
const crc = zlib.crc32 || (bytes => {
  let n = 0xffffffff;
  for (const byte of bytes) n = table[(n ^ byte) & 255] ^ (n >>> 8);
  return ~n >>> 0;
});
function paeth(a,b,c) {
  const x = Math.abs(b-c), y = Math.abs(a-c), z = Math.abs(a+b-c-c);
  return x<=y && x<=z ? a : y<=z ? b : c;
}

// Some native encoders write dimensions in a PNG eXIf chunk. Never permit
// its top-level orientation to rotate a label relative to the raw pixels.
function upright(exif) {
  const order=exif.toString('latin1',0,2);
  need(exif.length>=8 && (order==='MM'||order==='II'));
  const u16=n=>order==='MM'?exif.readUInt16BE(n):exif.readUInt16LE(n);
  const u32=n=>order==='MM'?exif.readUInt32BE(n):exif.readUInt32LE(n);
  const p=u32(4);
  need(u16(2)===42 && p>=8 && p+2<=exif.length);
  const end=p+2+12*u16(p);
  need(end+4<=exif.length && !u32(end));
  for (let i=p+2;i<end;i+=12) {
    if (u16(i)===274) need(u16(i+2)===3 && u32(i+4)===1 && u16(i+8)===1);
  }
}
// Restricted screenshot format. Ignore metadata without decompressing it.
// Reject palettes, transparency, animation, rotated images and interlace.
function decode(png) {
  need(Buffer.isBuffer(png) && png.length>=45 && png.length<=limit &&
    png.subarray(0,8).equals(signature));
  const parts=[];
  let width,height,channels,offset=8,count=0,ended=false,closed=false,exif=false;
  while (offset+12<=png.length) {
    const size=png.readUInt32BE(offset), start=offset+8, end=start+size;
    need(++count<=4096 && end+4<=png.length &&
      crc(png.subarray(offset+4,end))===png.readUInt32BE(end));
    const tag=png.toString('latin1',offset+4,start);
    if (count===1) {
      need(tag==='IHDR' && size===13);
      width=png.readUInt32BE(start);height=png.readUInt32BE(start+4);
      need(width>0 && height>0 && width<=8192 && height<=8192 && width*height<=limit);
      const kind=png[start+9];
      need(png[start+8]===8 && (kind===2||kind===6) &&
        !png[start+10] && !png[start+11] && !png[start+12]);
      channels=kind===6?4:3;
    } else if (tag==='IDAT') {
      need(!closed);
      parts.push(png.subarray(start,end));
    } else if (tag==='IEND') {
      need(size===0 && parts.length && end+4===png.length);
      ended=true;
      break;
    } else if (tag==='eXIf') {
      need(!exif && !parts.length);
      upright(png.subarray(start,end));exif=true;
    } else {
      need(['gAMA','cHRM','pHYs','sRGB','iCCP','tEXt','iTXt','zTXt','tIME','bKGD','sBIT'].includes(tag));
      if (parts.length) closed=true;
    }
    offset=end+4;
  }
  need(ended);
  const packed=Buffer.concat(parts),stride=1+width*channels;
  let result;
  try {
    result=zlib.inflateSync(packed,{maxOutputLength:height*stride,info:true});
  } catch { need(false); }
  const data=result.buffer;
  need(data.length===height*stride && result.engine.bytesWritten===packed.length);
  // Unfilter in place, retaining the one-byte row prefix.
  for (let i=0;i<data.length;i+=stride) {
    const mode=data[i];
    need(mode<=4);
    if (mode) for (let j=i+1;j<i+stride;j++) {
      const a=j>i+channels?data[j-channels]:0,b=i?data[j-stride]:0;
      const c=i && j>i+channels?data[j-stride-channels]:0;
      data[j]+=mode===1?a:mode===2?b:mode===3?(a+b)>>>1:paeth(a,b,c);
    }
    if (channels===4) for (let j=i+4;j<i+stride;j+=4) need(data[j]===255);
  }
  return {width,height,channels,stride,data};
}
function reader({width,height,channels,stride,data}) {
  function rgb(x,y) {
    need(Number.isInteger(x) && x>=0 && x<width && Number.isInteger(y) && y>=0 && y<height,'outside-raster');
    const p=y*stride+1+x*channels;
    return [data[p],data[p+1],data[p+2]];
  }
  return {width,height,rgb};
}
function rasterOf(png){return reader(decode(png));}
// A compact copy for whole-frame comparisons. Preserve the same PNG
// restrictions as OCR, including opaque alpha and no orientation changes.
function rgbPlane(png){
  const {width,height,channels,stride,data}=decode(png);
  const pixels=Buffer.alloc(width*height*3);
  for(let y=0;y<height;y++){
    let i=y*stride+1,j=y*width*3;
    if(channels===3)data.copy(pixels,j,i,i+width*3);
    else for(let x=0;x<width;x++,i+=4){
      pixels[j++]=data[i];pixels[j++]=data[i+1];pixels[j++]=data[i+2];
    }
  }
  return {width,height,pixels};
}

// Rebuild rather than forward a native PNG to a screenshot-only transport.
// No ancillary chunks, source paths, profiles, or extra bytes survive.
function plainScreenshot(input){
  return encodePlane(rgbPlane(input));
}
function encodePlane({width,height,pixels}){
  need(Number.isSafeInteger(width)&&width>0&&width<=8192&&
       Number.isSafeInteger(height)&&height>0&&height<=8192&&
       width*height<=limit&&Buffer.isBuffer(pixels)&&pixels.length===3*width*height);
  function chunk(kind,data){
    const bytes=Buffer.alloc(data.length+12);
    bytes.writeUInt32BE(data.length,0);bytes.write(kind,4,'ascii');data.copy(bytes,8);
    bytes.writeUInt32BE(crc(bytes.subarray(4,-4)),bytes.length-4);
    return bytes;
  }
  const header=Buffer.alloc(13);
  header.writeUInt32BE(width,0);header.writeUInt32BE(height,4);
  header[8]=8;header[9]=2;
  const stride=width*3,raw=Buffer.alloc((stride+1)*height);
  for(let i=0;i<height;i++)pixels.copy(raw,i*(stride+1)+1,i*stride,(i+1)*stride);
  const png=Buffer.concat([signature,chunk('IHDR',header),chunk('IDAT',zlib.deflateSync(raw)),
    chunk('IEND',Buffer.alloc(0))]);
  return {png,width,height};
}

// This adapter is for an otherwise neutral surface. All chromatic pixels,
// including stray patches anywhere in the frame, must form one filled
// rectangle with a single dark caption. The label may be off-centre.
function detect({width,height,channels,stride,data},lines,color,tolerance) {
  let l=width,t=height,r=0,b=0;
  for (let y=0;y<height;y++) {
    for (let x=0,p=y*stride+1;x<width;x++,p+=channels) {
      const red=data[p],green=data[p+1],blue=data[p+2];
      if (Math.max(red,green,blue)-Math.min(red,green,blue)<=16) continue;
      l=Math.min(l,x);r=Math.max(r,x+1);t=Math.min(t,y);b=Math.max(b,y+1);
    }
  }
  if (!r) return null;
  const check=ok=>need(ok,'ambiguous-highlight');
  const hits=lines.filter(a=>a.x<r && a.y<b && a.x+a.width>l && a.y+a.height>t);
  check(hits.length===1);
  const line=hits[0],name=line.text.trim();
  check(lines.filter(a=>a.text.trim()===name).length===1);
  const x0=Math.floor(line.x),x1=Math.ceil(line.x+line.width);
  const y0=Math.floor(line.y),y1=Math.ceil(line.y+line.height);
  const margin=Math.min(x0-l,r-x1,y0-t,b-y1);
  check(margin>=5);
  // On a neutral surface infer the single selection colour from the
  // actual corner, then verify the entire fill independently of OCR.
  if(color==='auto'){
    const start=t*stride+1+l*channels;
    color=[data[start],data[start+1],data[start+2]];
    check(Math.max(...color)-Math.min(...color)>16+2*tolerance);
  }
  // OCR boxes may miss the tips of a few glyphs. Preserve a solid rim
  // even when permitting this small amount of ink outside the box.
  const pad=Math.min(6,Math.floor(line.height/5),margin-5);
  let ink=0,fill=0;
  for (let y=t;y<b;y++) for (let x=l,p=y*stride+1+l*channels;x<r;x++,p+=channels) {
    const red=data[p],green=data[p+1],blue=data[p+2];
    const inside=x>=x0 && x<x1 && y>=y0 && y<y1;
    if (Math.abs(red-color[0])<=tolerance && Math.abs(green-color[1])<=tolerance &&
        Math.abs(blue-color[2])<=tolerance) {
      if (inside) fill++;
      continue;
    }
    check(x>=x0-pad && x<x1+pad && y>=y0-pad && y<y1+pad);
    // Only black text and its antialiased edges may interrupt the fill.
    const scale=Math.max(red,green,blue)/Math.max(...color);
    check(scale<=1 && Math.abs(red-color[0]*scale)<=tolerance+4 &&
      Math.abs(green-color[1]*scale)<=tolerance+4 && Math.abs(blue-color[2]*scale)<=tolerance+4);
    if (inside && scale<.4) ink++;
  }
  const area=(x1-x0)*(y1-y0);
  check(ink>=Math.max(2,area*.01) && fill>=area*.2);
  return name;
}

function createHighlightReader({recognize,color='auto',tolerance=20}={},readButtons) {
  need(typeof recognize==='function' && Number.isInteger(tolerance) && tolerance>=0 && tolerance<=48 &&
    (color==='auto'||Array.isArray(color) && color.length===3 && [0,1,2].every(i=>Number.isInteger(color[i]) &&
      color[i]>=0 && color[i]<=255) && Math.max(...color)-Math.min(...color)>16+2*tolerance),
    'bad-highlight-settings');
  const target=color.slice();
  return async function read(png,options={}) {
    options.signal?.throwIfAborted();
    const raster=decode(png);
    const scan=await recognize(Buffer.from(png),options);
    options.signal?.throwIfAborted();
    need(scan?.width===raster.width && scan.height===raster.height,'ocr-size-mismatch');
    need(Array.isArray(scan.lines) && scan.lines.length>0 && scan.lines.length<=96,'unreadable-image');
    for (const a of scan.lines) {
      need(a && typeof a.text==='string' && a.text.trim() && a.text.length<=512 &&
        [a.x,a.y,a.width,a.height].every(Number.isFinite) && a.x>=0 && a.y>=0 &&
        a.width>0 && a.height>0 && a.x+a.width<=raster.width && a.y+a.height<=raster.height,
        'unreadable-image');
    }
    const selected=detect(raster,scan.lines,target,tolerance);
    need(!Object.hasOwn(scan,'selected') || scan.selected===selected,'ambiguous-highlight');
    if(readButtons)return {...scan,selected,buttons:readButtons(reader(raster),scan.lines,selected)};
    return {...scan,selected};
  };
}
module.exports={createHighlightReader,rasterOf,rgbPlane,plainScreenshot,encodePlane};
