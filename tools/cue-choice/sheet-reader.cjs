'use strict';
// Segment a flat, monochrome text table by the actual ink on each axis.
// No absolute slots, OCR order, fixture coordinates, or expected values.
// Default reuse requires an exact whole word. Numeric parts are opt-in.
const {createHash}=require('node:crypto');
const {snapshot,textKey}=require('./switch-map.cjs');
const {encodePlane}=require('./sdk.cjs');
const need=(ok,code='sheet-layout')=>{if(!ok)throw Object.assign(Error(code),{code});};
const mid=(a,n)=>a+n/2;
function runs(axis,gap){
  const spans=[];
  let last;
  for(let i=0;i<axis.length;i++){
    if(!axis[i])continue;
    if(!last||i-last.end>=gap){last={start:i,end:i+1};spans.push(last);}
    else last.end=i+1;
  }
  return spans;
}
function segment({width:w,height:h,pixels:p},columns){
  const bg=p.readUIntBE(0,3),xs=new Uint8Array(w),ys=new Uint8Array(h);
  for(let y=0,i=0;y<h;y++)for(let x=0;x<w;x++,i+=3){
    if(p.readUIntBE(i,3)===bg)continue;
    need(x>=3&&x<w-3&&y>=3&&y<h-3);
    xs[x]=ys[y]=1;
  }
  const rows=runs(ys,6);
  need(rows.length>=3&&rows.length<=17);
  const scale=Math.min(...rows.map(r=>r.end-r.start));
  need(scale>=12&&rows.every(r=>r.end-r.start<=scale*2));
  const cols=runs(xs,Math.ceil(scale*1.3));
  need(cols.length===columns.length);
  const boxes=[];
  for(const [i,row] of rows.entries()){
    for(const [j,col] of cols.entries()){
      let l=w,r=-1,t=h,b=-1;
      for(let y=row.start;y<row.end;y++)for(let x=col.start;x<col.end;x++){
        if(p.readUIntBE((y*w+x)*3,3)===bg)continue;
        l=Math.min(l,x);r=Math.max(r,x);t=Math.min(t,y);b=Math.max(b,y);
      }
      const width=r-l+1,height=b-t+1;
      need(width>=3&&height>=scale*.5&&Math.abs(mid(t,height)-(row.start+row.end)/2)<=scale*.42);
      const hash=createHash('sha256').update(JSON.stringify([i===0,j,width,height,bg]));
      for(let y=t;y<=b;y++)hash.update(p.subarray(3*(w*y+l),3*(w*y+r+1)));
      boxes.push({x:l,y:t,width,height,key:hash.digest('hex')});
    }
  }
  return boxes;
}
function associate(frame,boxes,scan){
  need(scan?.width===frame.width&&scan.height===frame.height&&Array.isArray(scan.lines)&&
    scan.lines.length===boxes.length,'sheet-count');
  const texts=new Map();
  for(const line of scan.lines){
    const {x,y,width:w,height:h,text,confidence:c}=line;
    need([x,y,w,h].every(Number.isSafeInteger)&&x>=0&&y>=0&&w>0&&h>0&&
      x+w<=frame.width&&y+h<=frame.height&&Number.isFinite(c)&&c>=.95&&c<=1,'sheet-weak');
    const matches=boxes.filter(a=>{
      const margin=a.height*.45;
      return Math.max(Math.abs(x-a.x),Math.abs(y-a.y),Math.abs(x+w-a.x-a.width),
        Math.abs(y+h-a.y-a.height))<=margin;
    });
    need(matches.length===1&&!texts.has(matches[0]),'sheet-grounding');
    need(textKey(text)===text,'sheet-text');
    texts.set(matches[0],text);
  }
  return boxes.map(box=>texts.get(box));
}
function parse(text){
  if(text==='true'||text==='false')return text==='true';
  if(/^-?(?:0|[1-9]\d*)$/.test(text)&&Number.isSafeInteger(Number(text))&&String(Number(text))===text)
    return Number(text);
  need(/^\d{4}-\d\d-\d\d$/.test(text)&&Number.isFinite(Date.parse(text))&&
    new Date(text).toISOString().slice(0,10)===text,'sheet-value');
  return text;
}
function table(texts,columns){
  const n=columns.length;
  need(columns.every((name,j)=>texts[j]===name),'sheet-header');
  const rows=[];
  for(let i=n;i<texts.length;i+=n){
    const data=columns.slice(1).map((name,j)=>[name,parse(texts[i+j+1])]);
    const values=Object.freeze(Object.fromEntries(data));
    need(!rows.length||data.every(([k,v])=>typeof rows[0].values[k]===typeof v),'sheet-type');
    rows.push(Object.freeze({text:texts[i],values}));
  }
  need(new Set(rows.map(r=>textKey(r.text).toLowerCase())).size===rows.length,'sheet-duplicate');
  return Object.freeze(rows);
}
function createSheetReader({columns,recognize,reuseCells=false,reuseParts=false}={}){
  need(Array.isArray(columns)&&columns.length>=2&&columns.length<=9&&
    typeof recognize==='function'&&typeof reuseCells==='boolean'&&
    typeof reuseParts==='boolean'&&(!reuseParts||reuseCells),'invalid-sheet-options');
  columns=Array.from(columns);
  need(new Set(columns.map(k=>textKey(k).toLowerCase())).size===columns.length&&
    columns.every(k=>k.length<=48&&textKey(k)===k),'invalid-sheet-options');
  const memory=new Map();
  const parts=reuseParts?require('./sheet-parts.cjs').createParts():null;
  function reset(){memory.clear();parts?.clear();}
  let busy=false,closed=false,epoch=0;
  async function read(png,{signal}={}){
    need(!closed&&!busy,'sheet-unavailable');busy=true;
    const token=++epoch;
    try{
      signal?.throwIfAborted();
      const frame=snapshot(png);
      const boxes=segment(frame,columns);
      const hits=boxes.filter(box=>memory.has(box.key)).length;
      const plan=parts?.plan(frame,boxes,columns.length,memory);
      const local=boxes.map((b,i)=>memory.get(b.key)??plan?.values[i]);
      const ocr=local.includes(undefined);
      let texts;
      if(ocr){
        const clean=encodePlane(frame).png,copy=Buffer.from(clean);
        const scan=await recognize(copy,{signal});
        signal?.throwIfAborted();
        need(copy.equals(clean),'sheet-mutated');
        texts=associate(frame,boxes,scan);
      }else texts=local;
      const batch=new Map();
      for(const [i,{key}] of boxes.entries()){
        const prior=memory.get(key)??batch.get(key);
        need(prior===undefined||texts[i]===prior,'sheet-conflict');
        batch.set(key,texts[i]);
      }
      const rows=table(texts,columns);
      const evidence=plan?.verify(texts,ocr);
      return Object.freeze({rows,stats:Object.freeze({cells:boxes.length,hits,ocr,
        ...(evidence?{parts:evidence.stats}:{})}),
        // Only accepted operations may contribute text. A newer read
        // invalidates any earlier uncommitted observation.
        accept(){
          need(!closed&&epoch===token,'sheet-stale');epoch++;
          evidence?.accept();
          if(!reuseCells||!ocr)return;
          for(const [key,text] of batch){
            if(memory.size===256&&!memory.has(key))memory.delete(memory.keys().next().value);
            memory.set(key,text);
          }
        }});
    }catch(e){reset();throw e;}
    finally{busy=false;}
  }
  return Object.freeze({read,clear(){epoch++;reset();},close(){closed=true;epoch++;reset();}});
}
module.exports={createSheetReader};
