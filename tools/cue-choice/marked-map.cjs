'use strict';
// Only used by an explicitly opted-in host. The label geometry is a
// proposal. The caller must separately authorize the whole inventory,
// including the click centres, and guarantee independent binary marks.
const {createHash}=require('node:crypto');
const {readMarks}=require('./mark-labels.cjs');
const {snapshot,textKey}=require('./switch-map.cjs');
const {stateOf}=require('./switch-state.cjs');
const need=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
const digest=b=>createHash('sha256').update(b).digest('hex');
const cx=b=>b.x+(b.width>>1),cy=b=>b.y+(b.height>>1);
async function locate({shot,text,recognize,guard,signal,decoration}){
  need(!decoration,'mark-unstable-surface');
  async function ocr(source){
    const png=Buffer.from(source);
    guard();
    const scan=await recognize(png,{signal});
    guard();
    need(png.equals(source),'switch-frame-changed');
    return scan;
  }
  const marks=await readMarks(shot.clean,await ocr(shot.clean),ocr);
  need(marks.length>=3&&marks.length<=16,'unknown-mark-layout');
  const rows=Object.freeze(marks.map(({text,label,compact})=>{
    textKey(text);
    return Object.freeze({text,label,...compact});
  }));
  const target=rows.find(r=>r.text===text);
  need(target,'switch-label-absent');
  return Object.freeze({rows,target});
}
// Compare EVERY changed pixel. A label, slider, popup, or second mark
// changing with the first is not evidence for an isolated binary effect.
function change(a,b,row){
  const p=a.pixels,q=b.pixels,w=a.width;
  need(w===b.width&&a.height===b.height,'mark-size-mismatch');
  let x=w,y=a.height,endX=-1,endY=-1,n=0;
  for(let i=0,j=0;i<p.length;i+=3,j++){
    if(p[i]===q[i]&&p[i+1]===q[i+1]&&p[i+2]===q[i+2])continue;
    const u=j%w,v=Math.floor(j/w);
    need(u>=row.x&&u<row.x+row.width&&v>=row.y&&v<row.y+row.height,'mark-outside-effect');
    if(Math.max(Math.abs(p[i]-q[i]),Math.abs(p[i+1]-q[i+1]),Math.abs(p[i+2]-q[i+2]))>=16)n++;
    x=Math.min(x,u);y=Math.min(y,v);endX=Math.max(endX,u);endY=Math.max(endY,v);
  }
  need(n>=8&&endX-x>=2&&endY-y>=2,'mark-weak-effect');
  return {x,y,width:endX-x+1,height:endY-y+1};
}
function singleChange(before,after,panel){
  change(snapshot(before.clean),snapshot(after.clean),panel.target);
}
function readPatch(image,r){
  const p=Buffer.alloc(r.width*r.height*3);
  for(let i=0;i<r.height;i++){
    const start=((r.y+i)*image.width+r.x)*3;
    image.pixels.copy(p,i*r.width*3,start,start+r.width*3);
  }
  return p;
}
// The artwork around the mark can be different on every row. Transfer
// only the observed changing rectangle relative to the authorized centre.
// All remaining pixels, even inside each mark, stay pinned to this layout.
function transfer(p,a,b,r){
  if(p.equals(a)||p.equals(b))return {A:a,B:b};
  // Rounded edges may blend with different backgrounds. Infer a starting
  // state only with an exact interior, and predict an EXACT colour change
  // for every byte, including every edge. No fuzzy post-click checks.
  function matches(t){
    let different=0;
    for(let i=0;i<p.length;i+=3){
      if(p[i]===t[i]&&p[i+1]===t[i+1]&&p[i+2]===t[i+2])continue;
      const x=(i/3)%r.width,y=Math.floor(i/3/r.width);
      if(Math.min(x,y,r.width-1-x,r.height-1-y)>=2)return false;
      different++;
    }
    return different*10<=r.width*r.height;
  }
  const first=matches(a);
  need(first!==matches(b),'mark-unknown-appearance');
  const alt=Buffer.alloc(p.length);
  for(let i=0;i<p.length;i++){
    const v=p[i]+(first?1:-1)*(b[i]-a[i]);
    need(v>=0&&v<=255,'mark-colour-range');
    alt[i]=v;
  }
  return first?{A:p,B:alt}:{A:alt,B:p};
}
function compile({width,height,rows,boxes,templates,originText}){
  let background;
  let closed=false,hits=0;
  const evidence=new WeakMap();
  function decode(image){
    need(!closed&&image.width===width&&image.height===height,'mark-layout-changed');
    const clean=Buffer.from(image.pixels);
    const states=boxes.map((r,i)=>{
      const p=readPatch(image,r);
      const state=p.equals(templates[i].A)?'A':p.equals(templates[i].B)?'B':null;
      need(state,'mark-unknown-appearance');
      for(let i=0;i<r.height;i++){
        const start=3*((r.y+i)*width+r.x);
        clean.fill(0,start,start+3*r.width);
      }
      return state;
    });
    const fingerprint=digest(clean);
    if(background===undefined)background=fingerprint;
    need(background===fingerprint,'mark-layout-changed');
    return states;
  }
  function inspect(frame,used){
    const states=decode(frame),stamp=digest(frame.pixels);
    const result=rows.map((r,i)=>{
      const item=Object.freeze({...r,state:states[i]});
      evidence.set(item,{i,stamp});
      return item;
    });
    return Object.freeze({rows:Object.freeze(result),used});
  }
  function verify(first,last,row){
    const ref=evidence.get(row);
    if(closed||!ref)return false;
    const p=snapshot(first),q=snapshot(last);
    if(p.width!==width||p.height!==height||ref.stamp!==digest(p.pixels))return false;
    const old=decode(p),now=decode(q);
    return now.every((v,i)=>i===ref.i?v!==old[i]:v===old[i]);
  }
  function close(){closed=true;for(const {A,B} of templates){A.fill(0);B.fill(0);}}
  return function install(a,b,back){
    const initial=inspect(a,false),origin=initial.rows.find(r=>r.text===originText);
    need(origin?.state==='A'&&a.pixels.equals(back.pixels),'mark-not-restored');
    const next=decode(b);
    need(next.every((s,i)=>initial.rows[i]===origin?s==='B':s===initial.rows[i].state),'mark-not-isolated');
    return Object.freeze({initial,origin,verify,close,
      read(png,{guard,signal}={}){
        guard?.();signal?.throwIfAborted();
        const seen=inspect(snapshot(png),true);hits++;
        return seen;
      },
      stats:()=>Object.freeze({hits,layouts:closed?0:1})});
  };
}
function learnSwitchMap({before,changed,restored,panel,reverse,guard}){
  guard();
  need(panel===reverse,'switch-panel-changed');
  const a=snapshot(before),b=snapshot(changed),back=snapshot(restored);
  const {rows,target}=panel,{width,height}=a;
  need(back.width===width&&back.height===height,'mark-size-mismatch');
  const delta=change(a,b,target);
  const boxes=rows.map(row=>{
    const x=cx(row)+delta.x-cx(target),y=cy(row)+delta.y-cy(target);
    need(x>=row.x&&y>=row.y&&x+delta.width<=row.x+row.width&&y+delta.height<=row.y+row.height,
      'mark-unaligned');
    return {...delta,x,y};
  });
  const first=readPatch(a,delta),second=readPatch(b,delta);
  const templates=boxes.map(r=>transfer(readPatch(a,r),first,second,r));
  const install=compile({width,height,rows,boxes,templates,originText:target.text});
  return install(a,b,back);
}
module.exports={locate,stateOf,singleChange,learnSwitchMap};
