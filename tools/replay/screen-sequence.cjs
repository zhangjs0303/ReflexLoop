'use strict';

// Observation only. A stable image can be an idle menu, a frozen stream,
// or part of a cutscene. This component does not infer click permission.
function createScreenSequence(){
  const {createTransitionBook:make}=typeof module==='object'&&module.exports?
    require('./transition-book.cjs'):{createTransitionBook};
  const book=make(),views=[];
  const width=128,height=72,bytes=width*height*4;
  let time=-1,start=-1,anchor,quiet=false,hold=0,previous=null,decision=null;
  let frames=0,events=0,edges=0,hits=0,misses=0,breaks=0,rejected=0;
  let motionSince,extended=false;
  const totals=()=>Object.freeze({frames,states:views.length,events,edges,hits,misses,breaks,rejected});
  // RGB on a fixed 128 x 72 grid. Check local changes as well as the full
  // frame. A small foreground change should not vanish in a global average.
  function same(a,b){
    let sum=0;
    for(let y=0;y<height;y+=4)for(let x=0;x<width;x+=4){
      let local=0;
      for(let j=0;j<4;j++)for(let i=4*((y+j)*width+x),k=i+16;i<k;i+=4){
        const d=Math.max(Math.abs(a[i]-b[i]),Math.abs(a[i+1]-b[i+1]),Math.abs(a[i+2]-b[i+2]));
        if(d>64)return false;
        local+=d;
      }
      if(local>12*16)return false;
      sum+=local;
    }
    return sum<=4*width*height;
  }
  function sever(){
    if(previous!==null)breaks++;
    previous=null;decision=null;book.gap();
  }
  function gap(){
    sever();anchor=undefined;quiet=false;hold=0;motionSince=undefined;extended=false;
  }
  function observe({atMs,rgba}={}){
    if(!Number.isSafeInteger(atMs)||atMs<=time||atMs<0)throw Error('nonmonotone-time');
    if(!(rgba instanceof Uint8Array||rgba instanceof Uint8ClampedArray)||rgba.byteLength!==bytes||
       (typeof SharedArrayBuffer!=='undefined'&&rgba.buffer instanceof SharedArrayBuffer))
      throw Error('invalid-raster');
    const sample=new Uint8Array(rgba);
    for(let i=3;i<bytes;i+=4)if(sample[i]!==255)throw Error('nonopaque-raster');
    if(time>=0&&atMs-time>250)gap();
    time=atMs;frames++;
    const result=(status,event=null)=>Object.freeze({status,event,atMs,holdMs:atMs-start,
      id:status==='stable'?previous:null,next:status==='stable'?decision:null});
    if(!anchor||!same(sample,anchor)){
      if(quiet||!anchor)motionSince=atMs;
      quiet=false;hold=1;anchor=sample;start=atMs;
    }else hold++;
    if(!extended&&motionSince!==undefined&&atMs-motionSince>=2000){
      // Do not train a transition across long motion or a missing capture.
      sever();extended=true;
    }
    if(hold<4||atMs-start<300)return result('moving');
    if(quiet)return result(previous===null?'uncertain':'stable');
    quiet=true;motionSince=undefined;extended=false;
    let id=null,partial=false;
    for(let j=0;j<views.length;j++){
      const first=same(views[j],anchor),last=same(views[j],sample);
      if(!first&&!last)continue;
      if(!first||!last||id!==null){partial=true;break;}
      id=j+1;
    }
    // Never silently recycle an old ID or pick the nearest of two aliases.
    if(partial||id===null&&views.length===64){
      rejected++;sever();return result('uncertain');
    }
    const novel=id===null;
    if(novel){views.push(anchor);id=views.length;}
    if(id===previous)return result('stable');
    const from=previous;
    if(from!==null)edges++;
    const p=book.visit(id);
    if(p.verdict==='hit')hits++;
    if(p.verdict==='miss')misses++;
    previous=id;decision=p.next;
    const event=Object.freeze({index:++events,atMs,startMs:start,id,from,novel,...p});
    return result('stable',event);
  }
  return Object.freeze({observe,gap,totals});
}
if(typeof module==='object'&&module.exports)module.exports={createScreenSequence};
