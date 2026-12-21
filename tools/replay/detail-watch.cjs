'use strict';

// An observation can contradict a coarse match. No observation authorizes
// input. The caller supplies every stable sample, including a held screen
// with no new transition. Instantiate per source, never per UI label.
function createDetailWatch({width=960,height=540}={}){
  if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<8||height<8||
     width>4096||height>4096||width*height>960*540)throw Error('invalid-detail-size');
  const n=width*height,columns=Math.ceil(width/4),rows=Math.ceil(height/4);
  const current=new Uint16Array(n),counts=new Uint8Array(columns*rows);
  const seen=new Map();
  let last=-1;
  // Pack RGB565, preserving approximately 63.3 MiB for 64 reference
  // screens at the largest size. Contrast is measured on the masked RGB
  // channel values, not on packed integers. No tolerance accumulates.
  function pack(data){
    if(!(data instanceof Uint8Array||data instanceof Uint8ClampedArray)||
       data.byteLength!==4*n||typeof SharedArrayBuffer!=='undefined'&&data.buffer instanceof SharedArrayBuffer)
      throw Error('invalid-detail-raster');
    for(let i=0,j=0;i<n;i++,j+=4){
      if(data[j+3]!==255)throw Error('invalid-detail-raster');
      current[i]=(data[j]&248)<<8|(data[j+1]&252)<<3|data[j+2]>>3;
    }
  }
  function changed(prior){
    // Aggregate 4x4 cells into overlapping 8x8 windows. The last window
    // can be clipped. A small glyph split across two cells stays visible.
    counts.fill(0);
    let any=false;
    for(let y=0,i=0;y<height;y++){
      const line=(y>>2)*columns;
      for(let x=0;x<width;x++,i++){
        const a=prior[i],b=current[i];
        if(a===b)continue;
        if(Math.abs((a>>11)-(b>>11))>=5||Math.abs((a>>5&63)-(b>>5&63))>=10||
           Math.abs((a&31)-(b&31))>=5){counts[line+(x>>2)]++;any=true;}
      }
    }
    if(!any)return null;
    let max=4,left=0,top=0;
    for(let r=0;r<rows-1;r++)for(let c=0;c<columns-1;c++){
      const i=r*columns+c;
      const k=counts[i]+counts[i+1]+counts[i+columns]+counts[i+columns+1];
      if(k>max){max=k;left=c*4;top=r*4;}
    }
    if(max<5)return null;
    return {x:left,y:top,width:Math.min(8,width-left),height:Math.min(8,height-top),changed:max};
  }
  function observe({id,atMs,rgba}={}){
    if(!Number.isSafeInteger(atMs)||atMs<0||atMs<=last||!Number.isInteger(id)||id<1||id>64)
      throw Error('invalid-detail-sample');
    pack(rgba);
    last=atMs;
    const entry=seen.get(id);
    if(!entry){
      seen.set(id,{atMs,reference:current.slice(),conflict:null});
      return null;
    }
    if(entry.conflict)return null;
    const box=changed(entry.reference);
    if(!box)return null;
    entry.conflict=Object.freeze({id,firstMs:entry.atMs,atMs,...box});
    // Keep only the first contradictory crop, never another full frame.
    const w=Math.min(width,168),h=Math.min(height,56);
    const x=Math.min(width-w,Math.max(0,box.x+4-(w>>1)));
    const y=Math.min(height-h,Math.max(0,box.y+4-(h>>1)));
    const cut=raster=>{
      const data=new Uint8ClampedArray(w*h*4);
      for(let j=0,k=0;j<h;j++)for(let i=0;i<w;i++,k+=4){
        const p=raster[(y+j)*width+x+i];
        data[k]=p>>8&248;data[k+1]=p>>3&252;data[k+2]=(p&31)<<3;data[k+3]=255;
      }
      return data;
    };
    entry.crop={width:w,height:h,x,y,before:cut(entry.reference),after:cut(current)};
    entry.reference.fill(0);entry.reference=null;
    return entry.conflict;
  }
  function conflict(id){return seen.get(id)?.conflict??null;}
  function crop(id){
    const record=seen.get(id)?.crop;
    if(!record)return null;
    return {...record,before:record.before.slice(),after:record.after.slice()};
  }
  function reset(){
    for(const entry of seen.values()){
      entry.reference?.fill(0);entry.crop?.before.fill(0);entry.crop?.after.fill(0);
    }
    last=-1;seen.clear();current.fill(0);counts.fill(0);
  }
  return Object.freeze({observe,conflict,crop,reset});
}
if(typeof module==='object'&&module.exports)module.exports={createDetailWatch};
