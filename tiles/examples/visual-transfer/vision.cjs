'use strict';
// No board engine, screenshots only. Grid pitch, position and dimension come
// from the repeated flat tile backgrounds. Token names are irrelevant here.
const {PNG}=require('pngjs');
const ink=(p,x,y)=>p.data.readUIntBE((y*p.width+x)*4,3);
const BG=0x242424;
function points(p){
  for(let y=0;y<p.height;y++){
    const runs=[];
    for(let x=0;x<p.width;){
      if(ink(p,x,y)!==BG){x++;continue}
      const a=x++;
      while(x<p.width&&ink(p,x,y)===BG)x++;
      if(x-a>30)runs.push([a,x-a]);
    }
    const n=runs.length;
    if(n<3||n>12)continue;
    const [left,w]=runs[0],s=runs[1][0]-left;
    if(w%2||s<=w||!runs.every(([x,b],i)=>x===left+s*i&&w===b)||y+(n-1)*s+w>p.height)continue;
    if(!runs.every(([x])=>runs.every((_,i)=>ink(p,x,y+i*s)===BG)))continue;
    return {x:left+w/2,y:y+w/2,n,s};
  }
  throw Error('No regular grid in this screenshot');
}
const pos=({x,y,s},[r,c])=>[x+(c-1)*s,y+(r-1)*s];
const coord=(n,i)=>[1+Math.floor(i/n),1+i%n];
function frame(bytes,g=null){
  const image=PNG.sync.read(bytes);
  const geometry=g||points(image),{n}=geometry;
  const colors=Array.from({length:n*n},(_,i)=>{
    const [x,y]=pos(geometry,coord(n,i)),c=ink(image,x,y);
    for(let a=-3;a<=3;a++)for(let b=-3;b<=3;b++)
      if(ink(image,x+a,y+b)!==c)throw Error('No stable token centre');
    return c;
  });
  return {geometry,colors,lamp:ink(image,40,40)};
}
const plus=([u,v],[a,b])=>[u+a,v+b];
const sub=([u,v],[a,b])=>[u-a,v-b];
function at(pic,[r,c]){
  const n=pic.geometry.n;
  return r>0&&r<=n&&c>0&&c<=n?pic.colors[(r-1)*n+c-1]:null;
}
// Only observed holes and pre-move colour equality. Extract the two closest
// visible equal neighbours on a cleared line through a demonstrated target.
function extract(pre,post,act,seed){
  if(post.lamp!==0xd6ff3e)return [];
  const res=[],n=pre.geometry.n;
  const a=act.slice(0,2),b=act.slice(2);
  for(const [g,donor] of [[a,b],[b,a]]){
    if(at(post,g)!==BG)continue;
    const cleared=post.colors.flatMap((color,k)=>{
      const candidate=coord(n,k);
      return color===BG&&at(pre,candidate)===at(pre,donor)&&
        (candidate[0]!==donor[0]||candidate[1]!==donor[1])?[sub(candidate,g)]:[];
    });
    for(const axis of [0,1]){
      const other=1-axis;
      const offsets=cleared.filter(v=>v[axis]===0).sort((u,v)=>Math.abs(u[other])-Math.abs(v[other]));
      if(offsets.length<2)continue;
      const [p,q]=offsets, d=sub(donor,g);
      const span=[0,p[other],q[other]];
      if(Math.max(...span)-Math.min(...span)===2)res.push({d,p,q,seed});
    }
  }
  return res;
}
function find(pic,patterns){
  const n=pic.geometry.n;
  for(const pat of patterns){
    for(const sign of [1,-1])for(let turn=0;turn<4;turn++){
      const transform=([u,v])=>{
        v*=sign;
        for(let i=0;i<turn;i++)[u,v]=[-v,u];
        return [u||0,v||0];
      };
      const [d,p,q]=[pat.d,pat.p,pat.q].map(transform);
      for(let i=0;i<n*n;i++){
        const g=coord(n,i),from=plus(g,d),c=at(pic,from);
        if(c===null||c===at(pic,g)||c===BG||c!==at(pic,plus(g,p))||c!==at(pic,plus(g,q)))continue;
        return {action:[...from,...g],pattern:{g,d,p,q,seed:pat.seed}};
      }
    }
  }
  return null;
}
module.exports={frame,pos,find,extract};
