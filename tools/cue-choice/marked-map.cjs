'use strict';
// Only used by an explicitly opted-in host. The label geometry is a
// proposal. The caller must separately authorize the whole inventory,
// including the click centres, and guarantee independent binary marks.
const {createHash}=require('node:crypto');
const {readMarks}=require('./mark-labels.cjs');
const {textKey}=require('./switch-map.cjs');
const {readRaster:snapshot}=require('./frame-scope.cjs');
const {matchesInk}=require('./mark-match.cjs');
const {isWebMarkLabels}=require('./web-mark-labels.cjs');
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
  const {isPixelLabels,readPixelColumn}=require('./pixel-labels.cjs');
  let marks;
  if(isPixelLabels(recognize))marks=await readPixelColumn(shot.clean,ocr);
  else{
    const scan=await ocr(shot.clean);
    marks=isWebMarkLabels(recognize)?
      require('./row-patterns.cjs').findMarkColumn(shot.clean,scan):await readMarks(shot.clean,scan,ocr);
  }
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
function transfer(p,a,b,r,edgeTolerance){
  if(edgeTolerance){
    const first=matchesInk(p,a,r.width,r.height),second=matchesInk(p,b,r.width,r.height);
    if(first||second){
      need(first!==second,'mark-ambiguous-appearance');
      return {A:a,B:b};
    }
  }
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
function compile({width,height,rows,boxes,templates,originText,edgeTolerance=false,secondRow}){
  let background;
  let closed=false,hits=0;
  const evidence=new WeakMap();
  function decode(image){
    need(!closed&&image.width===width&&image.height===height,'mark-layout-changed');
    const clean=Buffer.from(image.pixels);
    const states=boxes.map((r,i)=>{
      const p=readPatch(image,r);
      const match=t=>edgeTolerance?matchesInk(p,t,r.width,r.height):p.equals(t);
      const first=match(templates[i].A),second=match(templates[i].B);
      need(!first||!second,'mark-ambiguous-appearance');
      const state=first?'A':second?'B':null;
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
    // Even a tolerable edge change in a second control must never be
    // attributed to the requested input.
    if(edgeTolerance&&boxes.some((box,i)=>i!==ref.i&&!readPatch(p,box).equals(readPatch(q,box))))return false;
    return now.every((v,i)=>i===ref.i?v!==old[i]:v===old[i]);
  }
  function close(){closed=true;for(const {A,B} of templates){A.fill(0);B.fill(0);}}
  return function install(a,b,back){
    const initial=inspect(a,false),origin=initial.rows.find(r=>r.text===originText);
    let partner;
    if(b){
      need(origin?.state==='A'&&(secondRow||a.pixels.equals(back.pixels)),'mark-not-restored');
      const next=decode(b);
      need(next.every((s,i)=>initial.rows[i]===origin?s==='B':s===initial.rows[i].state),'mark-not-isolated');
      if(secondRow){
        const middle=inspect(b,false);
        partner=middle.rows.find(r=>r.text===secondRow.text);
        need(partner&&partner.state===(secondRow.forward?'A':'B'),'mark-witness-polarity');
        const ref=evidence.get(partner);
        const observed=decode(back);
        need(observed.every((s,i)=>i===ref.i?s!==next[i]:s===next[i]),'mark-witness-effect');
        need(boxes.every((box,i)=>i===ref.i||readPatch(b,box).equals(readPatch(back,box))),'mark-witness-leak');
      }
    }
    return Object.freeze({initial,origin,partner,verify,close,
      read(png,{guard,signal}={}){
        guard?.();signal?.throwIfAborted();
        const seen=inspect(snapshot(png),true);hits++;
        return seen;
      },
      stats:()=>Object.freeze({hits,layouts:closed?0:1})});
  };
}
function family(source,shape,key){
  const layouts=new Map(source?[[key,source]]:[]),owners=new WeakMap(),candidates=new WeakMap();
  let closed=false;
  async function preview(png,{recognize,guard,signal}){
    guard();
    need(!closed&&layouts.size<4,'mark-transfer-unavailable');
    const image=snapshot(png),stamp=digest(png);
    const rows=await require('./mark-transfer.cjs').discover({image,shape,recognize,guard,signal});
    guard();need(!closed,'switch-reader-unavailable');
    let used=false;
    return surface=>{
      guard();
      need(!closed&&!used&&!layouts.has(surface),'mark-stale-preparation');
      used=true;
      const token=Object.freeze({});
      candidates.set(token,{surface,stamp,rows});
      return token;
    };
  }
  return Object.freeze({initial:source?.initial,origin:source?.origin,partner:source?.partner,
    template(stateB){
      need(!closed,'switch-reader-unavailable');
      return require('./indicator-store.cjs').encode(shape,stateB);
    },
    // Precompute geometry only. No layout or row evidence gets installed
    // until a new read matches this private, one-use candidate exactly.
    preview,
    async prepare(png,{surface,recognize,guard,signal}){
      guard();
      need(!closed,'switch-reader-unavailable');
      if(layouts.has(surface))return;
      const bind=await preview(png,{recognize,guard,signal});
      return bind(surface);
    },
    async read(png,options){
      const {surface,canTransfer,recognize,guard,signal}=options;
      guard();
      need(!closed,'switch-reader-unavailable');
      let current=layouts.get(surface),seen;
      if(!current){
        need(canTransfer&&layouts.size<4,'mark-transfer-unavailable');
        const image=snapshot(png);
        let rows;
        if(options.prepared!==undefined){
          const item=candidates.get(options.prepared);
          candidates.delete(options.prepared);
          need(item&&item.surface===surface&&item.stamp===digest(png),'mark-stale-preparation');
          rows=item.rows;
        }else rows=await require('./mark-transfer.cjs').discover({image,shape,recognize,guard,signal});
        guard();
        const boxes=rows.map(r=>({x:r.x+shape.dx,y:r.y+shape.dy,width:shape.width,height:shape.height}));
        const templates=boxes.map(r=>transfer(readPatch(image,r),shape.first,shape.second,r,shape.edgeTolerance));
        current=compile({width:image.width,height:image.height,rows,boxes,templates,edgeTolerance:shape.edgeTolerance})(image);
        layouts.set(surface,current);
        seen=current.initial;
      }else seen=current.read(png,options);
      for(const row of seen.rows)owners.set(row,current);
      return Object.freeze({...seen,binding:surface===key?'source':seen.used?'revisit':'transfer'});
    },
    verify:(p,q,r)=>!closed&&owners.get(r)?.verify(p,q,r)===true,
    stats:()=>Object.freeze({layouts:layouts.size,hits:[...layouts.values()].reduce((s,m)=>s+m.stats().hits,0)}),
    close(){
      closed=true;
      for(const m of layouts.values())m.close();
      layouts.clear();shape.first.fill(0);shape.second.fill(0);
    }
  });
}
function learnSwitchMap({before,changed,restored,panel,reverse,guard,surface,edgeTolerance=false,secondRow}){
  guard();
  if(secondRow){
    // Only reviewed actions on two distinct labels of one unchanged panel.
    // No third click is issued to get back to the starting picture.
    need(panel!==reverse&&panel.target.text!==reverse.target.text&&
      panel.rows.length===reverse.rows.length&&panel.rows.every((row,i)=>
        ['x','y','width','height','text'].every(k=>row[k]===reverse.rows[i][k])),
      'switch-panel-changed');
  }else need(panel===reverse,'switch-panel-changed');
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
  const templates=boxes.map(r=>transfer(readPatch(a,r),first,second,r,edgeTolerance));
  const install=compile({width,height,rows,boxes,templates,originText:target.text,edgeTolerance,secondRow});
  const source=install(a,b,back);
  if(surface===undefined)return source;
  return family(source,{edgeTolerance,first:Buffer.from(first),second:Buffer.from(second),
    outerW:target.width,outerH:target.height,dx:delta.x-target.x,dy:delta.y-target.y,
    width:delta.width,height:delta.height},surface);
}
module.exports={locate,stateOf,singleChange,learnSwitchMap,restore:shape=>family(undefined,shape,undefined)};
