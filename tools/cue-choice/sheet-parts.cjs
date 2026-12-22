'use strict';
// A bounded, optional reader for fixed-layout numeric values. Learn only
// from accepted OCR, never from a composite. No raw images survive a read.
const {createHash}=require('node:crypto');
const need=ok=>{if(!ok)throw Object.assign(Error('sheet-part-conflict'),{code:'sheet-part-conflict'});};

// A strip includes every pixel of a run of occupied x coordinates, its
// offset and the full cell height. Rejoining strips must account for all
// visible ink, including punctuation. A strip may contain multiple glyphs.
function strips(frame,box,col){
  const {x,y,width:w,height:h}=box,{pixels:p,width}=frame;
  if(w>640||h>128)return;
  const bg=p.readUIntBE(0,3),parts=[];
  let start=-1;
  for(let i=0;i<=w;i++){
    let ink=false;
    if(i<w)for(let j=0;j<h;j++){
      if(p.readUIntBE(3*((y+j)*width+x+i),3)!==bg){ink=true;break;}
    }
    if(ink&&start<0)start=i;
    if(!ink&&start>=0){
      if(parts.length>=16)return;
      const hash=createHash('sha256').update(JSON.stringify([col,bg,h,start,i]));
      for(let j=0;j<h;j++){
        const base=3*((y+j)*width+x);
        hash.update(p.subarray(base+3*start,base+3*i));
      }
      parts.push(hash.digest('base64'));
      start=-1;
    }
  }
  if(parts.length>=2)return parts;
}
function numeric(text){
  return /^(?:-?(?:0|[1-9][0-9]{0,15})|[0-9]{4}-[0-9]{2}-[0-9]{2})$/.test(text);
}
function cuts(parts){
  const pairs=[];
  for(let i=1;i<parts.length;i++)pairs.push([parts.slice(0,i).join(''),parts.slice(i).join('')]);
  return pairs;
}
function index(entries,memory){
  const words=new Map(),left=new Map(),right=new Map();
  function add(map,key,value){
    if(!map.has(key))map.set(key,[]);
    map.get(key).push(value);
  }
  for(const [key,{parts,text}] of entries){
    if(memory.get(key)!==text)continue;
    words.set(parts.join(''),text);
    for(const [l,r] of cuts(parts)){
      add(left,l,{r,text});
      add(right,r,{l,text});
    }
  }
  return {words,left,right,budget:50000};
}
function change(u,v){
  if(u.length!==v.length)return -1;
  let at=-1;
  for(let i=0;i<u.length;i++)if(u[i]!==v[i]){
    if(at>=0||!/[0-9]/.test(u[i])||!/[0-9]/.test(v[i]))return -1;
    at=i;
  }
  return at;
}
// Example: A=11, C=01 and B=02 predict D=12. D must be an exact
// splice of A's left and B's right. C must have B's left and A's right.
// Both substitutions must change just one digit, in left-to-right order.
function predict(parts,book){
  const {words,left,right}=book;
  let value,pattern;
  const witnesses=new Set();
  for(const [l,r] of cuts(parts)){
    if(!left.has(l))continue;
    for(const b of right.get(r)??[]){
      for(const c of left.get(b.l)){
        if(--book.budget<0)return;
        if(c.r===r)continue;
        const a=words.get(l+c.r);
        if(!a)continue;
        const i=change(c.text,a),j=change(c.text,b.text);
        if(i<0||j<=i)continue;
        const candidate=a.slice(0,j)+b.text[j]+a.slice(j+1);
        const pair=i+','+j;
        if(value!==undefined&&(value!==candidate||pattern!==pair))return;
        pattern=pair;
        value=candidate;
        // Several possible cuts of the same reference count only once.
        witnesses.add(c.text);
      }
    }
  }
  if(value!==undefined)return {value,pattern,support:witnesses.size};
}
function createParts(){
  const entries=new Map(),confirmed=new Set();
  let streak=0;
  function clear(){entries.clear();confirmed.clear();streak=0;}
  function plan(frame,boxes,n,memory){
    const book=index(entries,memory);
    const pieces=boxes.map((box,i)=>i>=n&&i%n?strips(frame,box,i%n):undefined);
    const predictions=pieces.map((parts,i)=>parts&&!memory.has(boxes[i].key)?predict(parts,book):undefined);
    const scope=(p,i)=>[i%n,boxes[i].height,frame.pixels.readUIntBE(0,3),
      p.value.replace(/[0-9]/g,'#'),p.pattern].join('/');
    const eligible=predictions.map((p,i)=>p&&p.support>=2&&confirmed.has(scope(p,i))?p.value:undefined);
    const count=eligible.filter(v=>v!==undefined).length;
    const audit=streak>=4&&count>0;
    return {
      values:audit?[]:eligible,
      verify(texts,ocr){
        const verified=new Set();
        let checked=0;
        if(ocr)for(const [i,p] of predictions.entries()){
          if(!p)continue;
          need(p.value===texts[i]);
          checked++;
          verified.add(scope(p,i));
        }
        return {
          stats:Object.freeze({composed:ocr?0:count,checked,audit}),
          accept(){
            if(!ocr){if(count)streak++;return;}
            if(audit)streak=0;
            for(const key of verified){
              if(confirmed.size===64&&!confirmed.has(key))confirmed.delete(confirmed.values().next().value);
              confirmed.add(key);
            }
            for(const [i,parts] of pieces.entries()){
              if(!parts||!numeric(texts[i]))continue;
              const key=boxes[i].key;
              if(entries.size===128&&!entries.has(key))entries.delete(entries.keys().next().value);
              entries.set(key,{parts,text:texts[i]});
            }
          }
        };
      }
    };
  }
  return {plan,clear};
}
module.exports={createParts};
