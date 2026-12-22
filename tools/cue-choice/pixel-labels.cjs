'use strict';
// Opt-in pixel path. The OCR callback receives only pixels and cancellation.
// A repeated shape nominates a column. Only the original, unmasked image
// can ground the proposal. The owner must still authorize the entire set.
const {rgbPlane,encodePlane}=require('./sdk.cjs');
const {findMarkColumn}=require('./row-patterns.cjs');
const observers=new WeakSet();
const need=(ok,code='unknown-pixel-column')=>{
  if(!ok)throw Object.assign(Error(code),{code});
};

function createPixelLabels({recognize}={}){
  need(typeof recognize==='function','invalid-pixel-ocr');
  const observe=async(png,{signal}={})=>{
    signal?.throwIfAborted();
    const copy=Buffer.from(png);
    const result=await recognize(copy,{signal});
    signal?.throwIfAborted();
    need(copy.equals(png),'switch-frame-changed');
    return result;
  };
  observers.add(observe);
  return Object.freeze(observe);
}
const isPixelLabels=fn=>observers.has(fn);
const overlaps=(a,b)=>a.x<b.x+b.width&&b.x<a.x+a.width&&a.y<b.y+b.height&&b.y<a.y+a.height;

// Connected components of a uniform surround, independent of hue and of
// the value inside it. A square must enclose a contrasting centre and have
// clear space outside on all four axes. Work and auxiliary memory are O(WH).
function column({width:w,height:h,pixels:p}){
  const n=w*h;
  need(n<=4194304,'pixel-column-budget');
  const seen=new Uint8Array(n),queue=new Uint32Array(n),groups=new Map();
  let candidates=0;
  const rgb=i=>p.readUIntBE(i*3,3);
  function contrast(a,b){
    return Math.max(Math.abs(p[a]-p[b]),Math.abs(p[a+1]-p[b+1]),Math.abs(p[a+2]-p[b+2]));
  }
  let head,tail,color;
  function add(i){
    if(!seen[i]&&rgb(i)===color){seen[i]=1;queue[tail++]=i;}
  }
  for(let start=0;start<n;start++){
    if(seen[start])continue;
    color=rgb(start);
    head=tail=0;add(start);
    let l=w,r=-1,t=h,b=-1;
    while(head<tail){
      const i=queue[head++],x=i%w,y=Math.floor(i/w);
      if(x<l)l=x;if(x>r)r=x;if(y<t)t=y;if(y>b)b=y;
      if(x)add(i-1);if(x+1<w)add(i+1);
      if(y)add(i-w);if(y+1<h)add(i+w);
    }
    const width=r-l+1,height=b-t+1;
    if(l<2||t<2||r+2>=w||b+2>=h||width<14||height<14||width>192||height>192||
        width>1.3*height||height>1.3*width||tail<.4*width*height)continue;
    const x=l+(width>>1),y=t+(height>>1);
    if(![y*w+l,y*w+r,t*w+x,b*w+x].every(i=>rgb(i)===color))continue;
    // Weak, rail-backed squares still count as competing explanations.
    // Only a unique column with clear boundaries on BOTH axes may proceed.
    const edges=[y*w+l-1,y*w+r+1,(t-1)*w+x,(b+1)*w+x].map(i=>contrast(start*3,i*3)>=36);
    if(!(edges[0]&&edges[1])&&!(edges[2]&&edges[3]))continue;
    const bg=rgb((t-1)*w+l-1);
    if(![(t-1)*w+r+1,(b+1)*w+l-1,(b+1)*w+r+1].every(i=>rgb(i)===bg))continue;
    let ink=0;
    for(let v=t+2;v<b-1;v++)for(let u=l+2;u<r-1;u++){
      if(contrast(start*3,3*(v*w+u))>=24)ink++;
    }
    if(ink<.025*width*height)continue;
    need(++candidates<=256,'pixel-column-budget');
    const key=[l,width,height].join('/');
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push({x:l,y:t,width,height,bg,clear:edges.every(Boolean)});
  }
  const repeated=[...groups.values()].filter(group=>group.length>=3);
  // Repeated ink inside a button can itself form a column. Only absorb
  // strictly concentric, smaller components with a distinct parent per row.
  function nested(group,outer){
    const parents=new Set();
    return group.every(i=>{
      const parent=outer.find(o=>o.clear&&i.width*3<=o.width*2&&i.height*3<=o.height*2&&
        Math.abs(2*(i.x-o.x)+i.width-o.width)<=1&&Math.abs(2*(i.y-o.y)+i.height-o.height)<=1);
      if(!parent||parents.has(parent))return false;
      parents.add(parent);return true;
    });
  }
  const matches=repeated.filter(g=>!repeated.some(o=>o!==g&&nested(g,o)));
  need(matches.length===1&&matches[0].length<=16);
  const rows=matches[0].sort((a,b)=>a.y-b.y);
  need(rows.every((r,i)=>r.clear&&(i===0||r.y>rows[i-1].y+r.height)));
  return rows;
}

async function readPixelColumn(png,ocr){
  const frame=rgbPlane(png),{width,height,pixels}=frame;
  const boxes=column(frame);
  for(const b of boxes){
    for(let y=b.y;y<b.y+b.height;y++){
      for(let x=b.x;x<b.x+b.width;x++)pixels.writeUIntBE(b.bg,3*(y*width+x),3);
    }
  }
  const scan=await ocr(encodePlane(frame).png);
  need(scan?.width===width&&scan.height===height&&Array.isArray(scan.lines)&&scan.lines.length<=512,'bad-pixel-ocr');
  const names=new Map(),labels=[];
  for(const l of scan.lines){
    need(typeof l.text==='string'&&l.text.length<=256&&l.text.trim()&&
      [l.x,l.y,l.width,l.height].every(Number.isSafeInteger)&&l.x>=0&&l.y>=0&&l.width>0&&l.height>0&&
      l.x+l.width<=width&&l.y+l.height<=height&&Number.isFinite(l.confidence)&&
      l.confidence>=0&&l.confidence<=1,'bad-pixel-ocr');
    const key=l.text.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu,' ');
    names.set(key,(names.get(key)||0)+1);
    need(!boxes.some(b=>overlaps(b,l)),'pixel-occlusion');
    if(boxes.some(b=>Math.abs(l.y+l.height/2-b.y-b.height/2)<=.5*b.height&&
      Math.max(l.x-b.x-b.width,b.x-l.x-l.width)<=2.5*b.width))labels.push(l);
  }
  need(labels.length===boxes.length&&labels.every(l=>l.confidence>0&&
    names.get(l.text.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu,' '))===1&&
    !scan.lines.some(other=>other!==l&&overlaps(other,l))),'ambiguous-pixel-labels');
  const verified=labels.map(l=>({...l}));
  need(verified.filter(l=>l.confidence<1).length<=4,'ambiguous-pixel-labels');
  for(const [i,l] of verified.entries())if(l.confidence<1){
    verified[i]=await require('./label-witness.cjs').corroborate(frame,l,ocr,'ambiguous-pixel-labels');
  }
  const found=findMarkColumn(png,{width,height,lines:verified});
  need(found.length===boxes.length&&found.every((r,i)=>['x','y','width','height']
    .every(k=>r.compact[k]===boxes[i][k])),'pixel-column-mismatch');
  return found;
}
module.exports={createPixelLabels,isPixelLabels,readPixelColumn};
