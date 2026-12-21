'use strict';

// Geometry suggestions for a narrow raster layout. No DOM, OCR, matching,
// hit testing, permissions or dispatch. Pixels alone cannot distinguish two
// controls painted as one, covered controls, or a decorative panel.
const {rgbPlane}=require('./sdk.cjs');
const {isProxy}=require('node:util/types');
const contrast=(a,b)=>Math.max(Math.abs((a>>16)-(b>>16)),
  Math.abs(((a>>8)&255)-((b>>8)&255)),Math.abs((a&255)-(b&255)));

function scan({pixels,width:W,height:H}){
  const read=(x,y)=>{
    const i=3*(y*W+x);
    return (pixels[i]<<16)|(pixels[i+1]<<8)|pixels[i+2];
  };
  const paper=read(0,0);
  for(let x=0;x<W;x++)if(read(x,0)!==paper||read(x,H-1)!==paper)return null;
  for(let y=1;y<H-1;y++)if(read(0,y)!==paper||read(W-1,y)!==paper)return null;

  // A smaller filled panel with its own contrasting content can masquerade
  // as the larger panel's label. Reject that ambiguous nested footprint.
  function nested(left,first,last,line,fill){
    const edge=read(left,first);
    if(edge===fill||last-left<7||line-first<7)return false;
    for(let x=left;x<=last;x++)if(read(x,first)!==edge||read(x,line)!==edge)return false;
    for(let y=first;y<=line;y++)if(read(left,y)!==edge||read(last,y)!==edge)return false;
    for(let y=first+1;y<line;y++)for(let x=left+1;x<last;x++)
      if(contrast(read(x,y),edge)>=48)return true;
    return false;
  }

  function panel(x,y,fill){
    if(contrast(fill,paper)<12)return null;
    // Top and left runs propose the rectangle. A one-pixel moat includes
    // the corners. Every pixel within two pixels of the edge must be fill.
    let right=x+1,bottom=y+1;
    while(right<W&&read(right,y)===fill)right++;
    while(bottom<H&&read(x,bottom)===fill)bottom++;
    const width=right-x,height=bottom-y;
    if(width<8||height<8||right>=W||bottom>=H)return null;
    for(let u=x-1;u<=right;u++)
      if(read(u,y-1)!==paper||read(u,bottom)!==paper)return null;

    // Accept a single compact band of ink. Keep weak antialiasing pixels
    // in the occupied area, but require independently visible foreground.
    const columns=new Uint8Array(width);
    let changed=0,strong=0,left=right,last=x,first=bottom,line=y;
    for(let v=y;v<bottom;v++){
      if(read(x-1,v)!==paper||read(right,v)!==paper)return null;
      for(let u=x;u<right;u++){
        const c=read(u,v);
        if(c===fill)continue;
        if(u<x+2||u>=right-2||v<y+2||v>=bottom-2)return null;
        if(++changed*4>width*height)return null;
        if(contrast(c,fill)>=48)strong++;
        if(first===bottom)first=v;
        if(v-line>3&&line!==y)return null;
        line=v;columns[u-x]=1;
        if(u<left)left=u;
        if(u>last)last=u;
      }
    }
    const inkHeight=line-first+1;
    if(strong<4||last<=left||inkHeight<2||inkHeight*4>height*3||nested(left,first,last,line,fill))return null;
    let gap=0;
    for(let u=left;u<=last;u++){
      if(columns[u-x])gap=0;
      else if(++gap>inkHeight)return null;
    }
    return Object.freeze({x,y,width,height});
  }

  // The first unexplained non-background pixel must be a top-left corner.
  // Skip only spans already inspected in full. No full-frame labels or
  // flood-fill queue; extra space is bounded by one row and 32 rectangles.
  const boxes=[],spans=new Map();
  for(let y=1;y<H-1;y++)for(let x=1;x<W-1;){
    const color=read(x,y);
    if(color===paper){x++;continue;}
    let box=spans.get(x);
    if(!box||y>=box.y+box.height){
      if(boxes.length===32)return null;
      box=panel(x,y,color);
      if(!box)return null;
      spans.set(x,box);boxes.push(box);
    }
    x+=box.width;
  }
  return boxes.length>=2?Object.freeze(boxes):null;
}

function proposeRectangles(png){
  // Match the cue router's working pixel budget before decoding the PNG.
  // rgbPlane validates format, chunks, compression limits and opacity.
  try{
    if(isProxy(png)||!Buffer.isBuffer(png)||png.length<45||png.length>8388608||
      png.readUInt32BE(16)*png.readUInt32BE(20)>4194304)return null;
    return scan(rgbPlane(png));
  }catch{return null;}
}
module.exports={proposeRectangles};
