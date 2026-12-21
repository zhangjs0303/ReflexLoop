'use strict';
// Synthetic graphics and a two-image, deterministic test teacher. No model or network.
const width=224,height=288;
const scope='private-surface',goal='Select the mark shown on the previous screen.';
const center=row=>({op:'click',x:112,y:72+48*row});

function mount(){
  const canvas=document.querySelector('canvas'),ctx=canvas.getContext('2d',{alpha:false});
  const {width,height}=canvas;
  window.epoch=0;
  let choices=null,chosen=-1;
  // Each symbol is a 10-by-6 binary pattern with a thin alternating border.
  // No font rasterization or accessibility labels are involved.
  function mark(id,x,y,fill){
    ctx.fillStyle=fill;
    for(let r=0;r<6;r++)for(let c=0;c<10;c++){
      let on=(c+r)%2===0;
      if(c>0&&c<9&&r>0&&r<5){
        let bits=id&(32+(r-1)*8+c-1);
        on=false;
        for(;bits;bits>>=1)if(bits&1)on=!on;
      }
      if(on)ctx.fillRect(x+c*3,y+r*3,3,3);
    }
  }
  window.showCue=id=>{
    window.epoch++;choices=null;chosen=-1;window.mouseLog=[];
    ctx.fillStyle='white';ctx.fillRect(0,0,width,height);
    mark(id,128,54,'black');
  };
  function paint(){
    ctx.fillStyle='#e3e3e3';ctx.fillRect(0,0,width,height);
    for(const [i,id] of choices.entries()){
      const top=48+i*48;
      ctx.fillStyle=i===chosen?'#16469d':i%2?'#f2f2f2':'white';
      ctx.fillRect(0,top,width,48);
      mark(id,20,top+15,i===chosen?'white':'black');
    }
  }
  window.showList=rows=>{window.epoch++;choices=rows;paint();};
  for(const name of ['mousedown','mouseup','click'])canvas.addEventListener(name,e=>{
    window.mouseLog.push([name,e.isTrusted,e.clientX,e.clientY]);
    if(name==='click'&&e.isTrusted&&choices&&e.clientY>=48){
      window.epoch++;chosen=Math.floor((e.clientY-48)/48);
      paint();
    }
  });
}

// Run on detached bitmaps, independently of the rendered controls. This
// function has no access to the test schedule, the ids or a selected index.
async function comparePNGs({cue,png}){
  async function decode(base64){
    const bytes=Uint8Array.from(atob(base64),c=>c.charCodeAt(0));
    const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/png'}));
    const c=new OffscreenCanvas(bitmap.width,bitmap.height),ctx=c.getContext('2d');
    ctx.drawImage(bitmap,0,0);bitmap.close();
    return ctx;
  }
  function pattern(ctx,x,y){
    const data=ctx.getImageData(x,y,30,18).data;
    let bits='';
    for(let i=0;i<data.length;i+=4)bits+=data[i]<100?'1':'0';
    return bits;
  }
  const [prompt,list]=await Promise.all([decode(cue),decode(png)]);
  const requested=pattern(prompt,128,54),hits=[];
  for(let row=0;row<5;row++)if(pattern(list,20,63+48*row)===requested)hits.push(row);
  return hits.length===1?{op:'click',x:112,y:72+hits[0]*48}:{op:'stop'};
}

function highlighted(){
  const ctx=document.querySelector('canvas').getContext('2d'),out=[];
  for(let i=0;i<5;i++){
    const [r,g,b]=ctx.getImageData(180,72+48*i,1,1).data;
    if(r===22&&g===70&&b===157)out.push(i);
  }
  return out;
}

function schedule(){
  // Warm-up choices change marks and positions. The last two identical
  // lists deliberately require different answers, then the layout gets
  // a fresh permutation of genuinely unseen marks.
  const fixed=[28,31,29,26,27];
  const cases=[1,4,0,3,2].map((row,i)=>({row,rows:Array.from({length:5},(_,j)=>5*i+j+1)}));
  cases.push({row:0,rows:fixed},{row:3,rows:fixed},{row:1,rows:[37,34,39,33,35]});
  return cases;
}
module.exports={width,height,scope,goal,center,mount,comparePNGs,highlighted,schedule};
