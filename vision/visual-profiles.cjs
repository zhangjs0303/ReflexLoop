'use strict';

// A bounded set of PNG-only relationships within ONE host authorization.
// Changes of arrangement are permitted only for identifiable label/value
// pairs on separate, flat panels and for repeated, interchangeable rows.
const {createHash}=require('node:crypto');
const digest=v=>createHash('sha256').update(v).digest('hex');
const key=v=>digest(JSON.stringify(v));
const pixel=(f,x,y)=>f.pixels.readUIntBE((y*f.width+x)*3,3);
const contains=(r,a)=>a.x>=r.x&&a.y>=r.y&&a.x+a.width<=r.x+r.width&&a.y+a.height<=r.y+r.height;
const overlaps=(a,b)=>a.x<b.x+b.width&&b.x<a.x+a.width&&a.y<b.y+b.height&&b.y<a.y+a.height;
const shape=r=>[r.x,r.y,r.width,r.height];

function fill(f,r,color){
  const sample=Buffer.alloc(3);
  sample.writeUIntBE(color,0,3);
  for(let y=r.y;y<r.y+r.height;y++){
    const i=(y*f.width+r.x)*3;
    f.pixels.fill(sample,i,i+r.width*3);
  }
}
function solid(f,r,color){
  for(let y=r.y;y<r.y+r.height;y++)for(let x=r.x;x<r.x+r.width;x++)
    if(pixel(f,x,y)!==color)return false;
  return true;
}
// Discover an enclosing panel from the empty margin of a matched sample.
// Hidden boundaries, an extra instruction or merged fields fail the
// subsequent whole-panel reconstruction. The host supplies no boxes.
function rectangle(f,n){
  const a=n.x-3,b=n.y-3;
  if(a<1||b<1)return;
  const color=pixel(f,a,b);
  let x=a,y=b,right=a,low=b;
  while(x>0&&pixel(f,x-1,b)===color)x--;
  while(right+1<f.width&&pixel(f,right+1,b)===color)right++;
  while(y>0&&pixel(f,a,y-1)===color)y--;
  while(low+1<f.height&&pixel(f,a,low+1)===color)low++;
  const r={x,y,width:right-x+1,height:low-y+1};
  if(!contains(r,n)||!x||!y||right+1===f.width||low+1===f.height)return;
  return {r,color};
}
function rim(f,r,color){
  const {x,y,width,height}=r;
  if(!x||!y||x+width>=f.width||y+height>=f.height)return false;
  return solid(f,{x:x-1,y:y-1,width:width+2,height:1},color)&&
    solid(f,{x:x-1,y:y+height,width:width+2,height:1},color)&&
    solid(f,{x:x-1,y,width:1,height},color)&&solid(f,{x:x+width,y,width:1,height},color);
}
const around=t=>({x:t.x-3,y:t.y-3,width:t.width+6,height:t.height+6});
const framed=(f,t)=>[t.width,t.height,digest(f.motion.cut(f,around(t)))];

function prepare({motion,surroundings,score}){
  return function arrange(frame,tokens,slots,v){
    const first=slots[0],stride=slots[1].y-first.y;
    if(first.x<1||first.y<1||stride<=first.height)return;
    const paper=pixel(frame,first.x-1,first.y-1);
    const panels=[],captions=[];
    for(const ref of v.refs){
      const t=ref.token,box=rectangle(frame,t);
      if(!box||box.color===paper)return;
      const {r,color}=box;
      if(!rim(frame,r,paper)||slots.some(b=>overlaps(b,r))||panels.some(p=>overlaps(p.r,r)))return;
      const siblings=tokens.filter(n=>n!==t&&overlaps(r,n));
      if(siblings.length!==1)return;
      const c=siblings[0];
      if(!contains(r,around(c))||!contains(r,around(t))||overlaps(around(c),around(t)))return;
      const horizontal=c.x+c.width<t.x&&Math.abs(c.y+c.height/2-t.y-t.height/2)<=6;
      const vertical=c.y+c.height<t.y&&Math.abs(c.x-t.x)<=6;
      if(!horizontal&&!vertical||captions.some(n=>score(n,c)>=0.94))return;
      captions.push(c);
      const label=key([color,...framed({...frame,motion},c)]);
      panels.push({r,label,ref,color,axis:horizontal?'row':'column'});
    }
    const erased=surroundings(frame,[...v.items,...v.refs.map(s=>s.token),...captions]);
    if(!erased)return;
    const canvas={width:frame.width,height:frame.height,pixels:erased.clean};
    for(const {r,color} of panels){
      if(!solid(canvas,r,color))return;
      fill(canvas,r,paper);
    }
    let rowPattern;
    for(const [i,r] of slots.entries()){
      if(!rim(frame,r,paper)||r.x!==first.x||r.y!==first.y+i*stride)return;
      const pattern=digest(motion.cut(canvas,r));
      rowPattern??=pattern;
      if(pattern!==rowPattern)return;
      fill(canvas,r,paper);
    }
    panels.sort((a,b)=>a.label<b.label?-1:a.label>b.label?1:0);
    const labels=panels.map(p=>p.label);
    if(new Set(labels).size!==panels.length)return;
    // All remaining pixels stay at their original positions, including
    // every unpaired heading and any marks outside the repeated rows.
    const identity=key([frame.width,frame.height,digest(canvas.pixels),paper,labels,
      shape(first),stride,rowPattern]);
    const arrangement=key([panels.map(p=>[p.label,shape(p.r),p.axis]),slots.length]);
    return {identity,arrangement,refs:panels.map(p=>p.ref)};
  };
}

function createProfiles({limit,make,motion,surroundings,score,marks,allowFlat=false}){
  const arrange=prepare({motion,surroundings,score}),bank=[];
  let current=null,relocated=false,suspended=false,audits=0,blocked=false;
  function begin(){current=null;relocated=blocked=false;}
  function veto(){
    suspended=true;
    for(const m of bank)m.veto();
    bank.length=0;
  }
  const brief=m=>{
    const {readyHabits,checks,examples}=m.counts();
    return {readyHabits,checks,examples};
  };
  const empty={visualMatch:true,examples:0,regions:0,storedHabits:0,readyHabits:0,
    candidates:0,minimumFields:null,repairs:0,repeatHabits:0,checks:0};
  function counts(){
    return {...(bank[current]?.counts()??empty),suspended,visualProfiles:limit,
      slot:current,profiles:bank.map(brief),relocated};
  }
  function lookup(frame,out){
    Object.assign(out,{votes:0,unseenRules:0,repaired:false,previousMinimum:null,alternativeOrder:null});
    if(suspended)return {miss:'suspended'};
    if(!bank.length)return {miss:'collecting'};
    const parts=marks(frame);
    if(!parts)return {miss:'unseen-pixels'};
    let claim;
    for(const [i,m] of bank.entries()){
      const fields={},result=m.lookup(frame,fields,parts);
      if(!m.accepts())continue;
      if(claim){blocked=true;return {miss:'divided-vote'};}
      claim={i,result,fields};
    }
    if(!claim)return {miss:'unseen-pixels'};
    current=claim.i;relocated=bank[current].moved();
    Object.assign(out,claim.fields);
    return claim.result;
  }
  function observe(before,after,action,habit,guess,out){
    if(suspended||blocked)return;
    if(current===null){
      if(bank.length>=limit)return;
      let m=make(arrange);
      const tmp={};
      m.observe(before,after,action,null,null,tmp);
      if(!m.identity()&&allowFlat){
        m=make();
        m.observe(before,after,action,null,null,{});
      }
      if(!m.identity()||bank.some(n=>m.identity()===n.identity()))return;
      current=bank.length;bank.push(m);
      return;
    }
    const m=bank[current];
    m.observe(before,after,action,habit,guess,out);
    if(m.counts().suspended){begin();veto();return;}
    if(out.eligible&&out.agreed)audits=0;
  }
  return {begin,slot:()=>current,rule:()=>bank[current],ambiguous:()=>blocked,
    counts,lookup,observe,veto,sinceAudit:()=>audits,
    confirms:(...args)=>bank[current].confirms(...args),
    available:h=>bank[current].available(h),repeatReady:()=>false,
    local:h=>{bank[current].local(h);audits++;}};
}
module.exports={createProfiles};
