'use strict';
// Geometry for a read-only overlay. An OCR caption between a compact mark
// and a long strip is evidence of alignment, never of state or clickability.
const {rgbPlane}=require('./sdk.cjs');
const empty=Object.freeze([]);
const box=({x,y,width,height})=>Object.freeze({x,y,width,height});
const cy=b=>b.y+b.height/2;
const overlap=(a,b)=>a.x<b.x+b.width&&a.x+a.width>b.x&&a.y<b.y+b.height&&a.y+a.height>b.y;
const median=xs=>xs.sort((a,b)=>a-b)[xs.length>>1];
const key=s=>s.normalize('NFKC').replace(/\s+/gu,' ').trim();

function readLines(scan,w,h){
  if(scan?.width!==w||scan?.height!==h||!Array.isArray(scan.lines)||scan.lines.length>512)
    throw Error('bad-row-scan');
  return Array.from(scan.lines,l=>{
    const {text,x,y,width,height,confidence}=l;
    if(typeof text!=='string'||text.length<1||text.length>2048||!key(text)||
       !Number.isFinite(confidence)||confidence<0||confidence>1||
       ![x,y,width,height].every(Number.isSafeInteger)||x<0||y<0||width<1||
       height<1||x+width>w||y+height>h)throw Error('bad-row-line');
    return {text,x,y,width,height,confidence};
  });
}

function rowFor(image,line,lines,marksOnly=false){
  const {pixels:p,width:w,height:h}=image;
  const s=line.height,center=Math.floor(cy(line)),margin=Math.floor(1.2*s);
  if(center<margin||center+margin>=h)return;
  // Sample the paper just above and below the caption, in local text units.
  // Estimate local contrast without a fixed palette or screen coordinates.
  const ground=[[],[],[]];
  for(const sign of [-1,1]){
    const y=center+sign*Math.round(.84*s);
    for(let i=1;i<=9;i++){
      const k=3*(y*w+line.x+Math.floor(i*line.width/10));
      for(let c=0;c<3;c++)ground[c].push(p[k+c]);
    }
  }
  const bg=ground.map(median);
  if(ground.some((values,c)=>values.filter(x=>Math.abs(x-bg[c])>24).length>4))return;
  function ink(x,y){
    const k=3*(y*w+x);
    return Math.max(Math.abs(p[k]-bg[0]),Math.abs(p[k+1]-bg[1]),Math.abs(p[k+2]-bg[2]))>=36;
  }
  let glyph=0;
  for(let y=line.y;y<line.y+s;y++)for(let x=line.x;x<line.x+line.width;x++)if(ink(x,y))glyph++;
  if(glyph<.03*s*line.width||glyph>.88*s*line.width)return;
  function side(dir){
    const start=dir===1?line.x+line.width:line.x-1;
    let first=-1,last=-1,solid=0;
    const band=Math.floor(.31*s);
    for(let i=0;i<=26*s;i++){
      const x=start+i*dir;
      if(x<0||x>=w)break;
      let count=0;
      for(let y=center-band;y<=center+band;y++)if(ink(x,y))count++;
      if(count>=Math.max(2,.15*s)){
        if(first<0)first=i;
        last=i;solid++;
      }else if(first<0?i>2.5*s:i-last>Math.max(1,.1*s))break;
    }
    if(first<0||last>=26*s)return;
    const a=start+dir*first,b=start+dir*last;
    const x=Math.min(a,b),width=Math.abs(b-a)+1;
    if(x<1||x+width>=w||solid<.83*width||width<.58*s)return;
    // Trace rows vertically outwards from the centre. A rail's handle
    // may extend past its narrower body. Count both in the same outline.
    function edge(step){
      let end=center;
      for(let y=center;Math.abs(y-center)<=margin;y+=step){
        let n=0;
        for(let u=x;u<x+width;u++)if(ink(u,y))n++;
        if(n<Math.max(2,.15*s))break;
        end=y;
      }
      return end;
    }
    const y=edge(-1),bottom=edge(1),height=bottom-y+1;
    if(y<=center-margin||bottom>=center+margin||height<.32*s||
       Math.abs(y+height/2-center)>.32*s)return;
    const r=box({x,y,width,height});
    if(lines.some(other=>overlap(r,other)))return;
    return r;
  }
  const left=side(-1),right=side(1);
  if(marksOnly){
    const candidates=[left,right].filter(b=>b&&b.width<=1.95*s&&b.height>=.65*s&&
      b.height<=1.95*s&&b.width>=.66*b.height&&b.width<=1.5*b.height);
    if(candidates.length!==1)return;
    const compact=candidates[0];
    return Object.freeze({text:line.text,label:box(line),compact,side:compact===left?'left':'right'});
  }
  if(!left||!right)return;
  const [compact,track]=left.width<right.width?[left,right]:[right,left];
  if(compact.width>1.95*s||compact.height<.65*s||compact.height>1.95*s||
    compact.width<.66*compact.height||compact.width>1.5*compact.height||
    track.width<5*s||track.width<3*track.height)return;
  return Object.freeze({text:line.text,label:box(line),compact,track,side:compact===left?'left':'right'});
}

function aligned(a,b){
  const s=Math.min(a.label.height,b.label.height);
  if(a.side!==b.side||Math.abs(a.label.height-b.label.height)>.32*s)return false;
  for(const k of ['track','compact']){
    const x=a[k],y=b[k];
    if(Math.abs(x.x-y.x)>.5*s||Math.abs(x.x+x.width-y.x-y.width)>.5*s||
       Math.abs(x.height-y.height)>.55*s)return false;
  }
  return true;
}

function findRowPatterns(png,scan){
  if(!Buffer.isBuffer(png)||png.length>8388608)throw Error('bad-row-image');
  const image=rgbPlane(png);
  if(image.width*image.height>4194304)return empty;
  const lines=readLines(scan,image.width,image.height);
  const names=new Map();
  for(const l of lines)names.set(key(l.text),(names.get(key(l.text))||0)+1);
  let budget=32000000;
  const rows=[];
  for(const l of lines){
    if(l.confidence<.9||l.height<8||l.height>160||l.width>8*l.height||
       names.get(key(l.text))!==1||lines.some(o=>o!==l&&overlap(o,l)))continue;
    budget-=l.height*l.height*90;
    if(budget<0)return empty;
    const row=rowFor(image,l,lines);
    if(row)rows.push(row);
  }
  // Require a run of distinct labels with a common vertical pitch.
  rows.sort((a,b)=>cy(a.label)-cy(b.label)||a.label.x-b.label.x);
  const chosen=new Set();
  for(const a of rows){
    const group=rows.filter(b=>aligned(a,b));
    for(let j=2;j<group.length;j++){
      const triple=group.slice(j-2,j+1);
      const [r,t,u]=triple,s=t.label.height;
      const first=cy(t.label)-cy(r.label),second=cy(u.label)-cy(t.label);
      if(Math.min(first,second)<1.6*s||Math.max(first,second)>5*s||
         Math.abs(first-second)>.4*s||!aligned(r,u)||!aligned(r,t)||!aligned(t,u)||
         triple.some((b,i)=>i&&['compact','track'].some(k=>overlap(b[k],triple[i-1][k]))))continue;
      triple.forEach(row=>chosen.add(row));
    }
  }
  const out=rows.filter(row=>chosen.has(row));
  for(const row of out)for(const other of out){
    if(other===row)continue;
    if([row.compact,row.track].some(r=>overlap(r,other.compact)||overlap(r,other.track)))return empty;
  }
  return Object.freeze(out);
}
// Separate, deliberately stricter entry for an exact allowlist of visible
// labels. It never searches subsets or treats the mark as an input grant.
// The other side of a label may be empty or have a variable-width bar.
function findMarkColumn(png,scan){
  if(!Buffer.isBuffer(png)||png.length>8388608)throw Error('bad-row-image');
  const image=rgbPlane(png);
  if(image.width*image.height>4194304)return empty;
  const lines=readLines(scan,image.width,image.height);
  if(lines.length<3||lines.length>16||new Set(lines.map(l=>key(l.text))).size!==lines.length)return empty;
  let budget=32000000;
  const rows=[];
  for(const l of lines){
    budget-=l.height*l.height*90;
    if(budget<0||l.confidence!==1||l.height<8||l.height>160||l.width>8*l.height||
       lines.some(o=>o!==l&&overlap(o,l)))return empty;
    const row=rowFor(image,l,lines,true);
    if(!row)return empty;
    rows.push(row);
  }
  rows.sort((a,b)=>cy(a.label)-cy(b.label));
  const root=rows[0];
  for(let j=1;j<rows.length;j++){
    const item=rows[j],a=item.compact,b=root.compact;
    if(item.side!==root.side||a.x!==b.x||a.width!==b.width||a.height!==b.height||
       a.y<=rows[j-1].compact.y+rows[j-1].compact.height)return empty;
  }
  return Object.freeze(rows);
}
module.exports={findRowPatterns,findMarkColumn};
