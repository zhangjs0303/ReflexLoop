'use strict';

// A fictional time trial. Draw only into the supplied canvas. The observer
// receives pixels, never the scene index, cost, geometry or job metadata.
function drawDetailDemo(ctx,ms){
  const ink='#0b0d0e',paper='#f1f3ef',dim='#abb0b0',fog='#737a7a',grid='#34393a',lime='#ccff51';
  const mono='Menlo, Consolas, monospace',sans='Arial, "PingFang SC", "Microsoft YaHei", sans-serif';
  function rect(x,y,w,h,fill){ctx.fillStyle=fill;ctx.fillRect(x,y,w,h);}
  function line(points,c,w=1,fill=false){
    ctx.beginPath();ctx.moveTo(points[0],points[1]);
    for(let i=2;i<points.length;i+=2)ctx.lineTo(points[i],points[i+1]);
    if(fill){ctx.fillStyle=c;ctx.fill();}
    else{ctx.lineWidth=w;ctx.strokeStyle=c;ctx.stroke();}
  }
  const label=(s,x,y,n,c=paper,b=600,align='left',font=sans)=>{
    ctx.font=b+' '+n+'px '+font;ctx.fillStyle=c;ctx.textAlign=align;ctx.fillText(s,x,y);
  };
  const data=(s,x,y,n=14,c=dim,a='left')=>label(s,x,y,n,c,500,a,mono);
  function flag(x,y,c){
    for(let r=0;r<3;r++)for(let i=0;i<5;i++)
      if((r+i)%2===0)rect(x+i*5-r,y+r*5,5,5,c);
  }
  function button(x,y,w,title,color=lime){
    rect(x,y,w,54,color);
    label(title,x+19,y+28,18,ink,700);
    line([x+w-46,y+27,x+w-21,y+27],ink,2);
    line([x+w-30,y+18,x+w-21,y+27,x+w-30,y+36],ink,2);
  }
  function trim(s){
    rect(0,0,960,540,ink);
    for(let k=0;k<3;k++)line([43+10*k,23,34+10*k,42],k===2?lime:paper,6);
    label('VECTOR',78,34,20,paper,800);
    data('RUN',165,34,17,lime);
    rect(223,22,1,22,grid);
    label(s,246,34,15,dim);
    data('TRIAL   /   03',922,34,14,paper,'right');
    rect(36,64,888,1,grid);
    rect(36,485,888,1,grid);
    flag(38,505,dim);
    label('计时赛',76,513,14,dim);
    data('R-03     /     03 LAPS     /     4.82 KM',922,513,13,dim,'right');
  }
  // Layers of mountains, a striped sun and a banked curve in perspective.
  function course(x,y,w,h){
    ctx.save();
    ctx.translate(x,y);ctx.scale(w/888,h/376);
    ctx.beginPath();ctx.rect(0,0,888,376);ctx.clip();
    rect(0,0,888,376,'#16191a');
    for(let i=0;i<26;i++)rect(0,196-i*8,888,1,'#202425');
    for(let i=0;i<32;i++)rect(i*30,0,1,220,'#202425');
    const sx=643,sy=135,r=103;
    for(let j=-r;j<r;j+=5){
      const t=Math.sqrt(r*r-j*j);
      rect(sx-t,sy+j,2*t,j<0?5:j<43?4:2,paper);
    }
    for(let n=0;n<3;n++){
      const ridge=[];
      for(let i=-60;i<=960;i+=28){
        const z=171+n*25+(24*Math.sin(i*.013+n*2)+16*Math.cos(i*.037+n)+7*Math.cos(i*.1))*
          (.2+Math.abs(i-555)/250);
        ridge.push(i,z);
      }
      line([...ridge,980,380,-60,380],['#555b5c','#343839','#121415'][n],1,true);
      line(ridge,['#818989','#5e6465','#44494a'][n],1.2);
    }
    // Both edges of each stripe follow the same centreline.
    const road=(s,t)=>[557+Math.sin(t*5.9)*86-202*t+s*(3+284*t*t),215+166*t*t];
    function lane(a,b,c,lo=0,hi=1){
      const poly=[];
      for(let i=0;i<=56;i++)poly.push(...road(a,lo+(hi-lo)*i/56));
      for(let i=56;i>=0;i--)poly.push(...road(b,lo+(hi-lo)*i/56));
      line(poly,c,1,true);
    }
    lane(-1,1,'#2b3032');
    for(const s of [-1,1]){
      lane(s,1.012*s,paper);
      lane(.925*s,.944*s,paper);
      for(let j=0;j<13;j++)lane(.951*s,.994*s,lime,Math.sqrt(j/13),Math.sqrt((j+.5)/13));
      for(let j=0;j<8;j++)lane(.327*s,.339*s,dim,j/8,(j+.47)/8);
      for(const t of [.21,.34,.5,.72,.96]){
        const [u,v]=road(s*1.1,t),top=v-119*t;
        rect(u,top,6*t,118*t,grid);rect(u,top,6*t,52*t,lime);
        line([u,top,u-32*t*s,top-18*t,u-65*t*s,top-18*t],dim,3*t);
      }
    }
    ctx.restore();
  }
  function start(){
    trim('选择赛道');
    course(36,84,888,382);
    rect(60,116,84,25,lime);data('R - 03',102,129,14,ink,'center');
    label('断层环线',58,183,49,paper,800);
    data('FAULT CIRCUIT',61,227,16,paper);
    rect(36,390,888,76,'#181b1c');
    data('01:29.415',60,429,25,paper);
    label('个人最佳',220,429,15,dim);
    button(665,401,244,'开始计时');
  }
  function finish(){
    trim('比赛结果');
    label('刷新个人最佳',36,126,34);
    data('FINISH    /    NEW BEST',38,169,15,lime);
    data('01:28.324',32,242,65,paper);
    data('− 1.091 s',38,306,24,lime);
    rect(38,352,385,1,grid);
    for(let i=0;i<9;i++)line([49+i*16,382,36+i*16,410],i<7?grid:lime,7);
    label('计时完成',37,444,17);
    rect(466,95,458,360,'#16191a');
    label('分段成绩',492,127,19);
    data('SPLITS',898,127,14,fog,'right');
    for(let j=0;j<3;j++){
      const y=186+85*j;
      rect(492,y-29,406,1,grid);
      data('LAP 0'+(j+1),492,y,15,dim);
      data(['00:30.157','00:28.425','00:29.742'][j],898,y,21,j===1?lime:paper,'right');
      rect(492,y+24,406,6,grid);rect(492,y+24,[402,379,396][j],6,j===1?lime:dim);
    }
    label('最快圈',492,428,14,dim);data('02',898,428,16,lime,'right');
  }
  function settle(paid){
    trim('赛后结算');
    label('成绩已记录',36,124,36);
    data('01:28.324',548,124,22,paper,'right');
    course(36,166,512,229);
    label('断层环线',36,437,19);
    data('R-03',547,437,15,dim,'right');
    rect(581,98,1,354,grid);
    label('再次挑战',614,124,30);
    data('RETRY   /   SAME TRACK',616,162,14,dim);
    rect(616,198,306,1,grid);
    label('当前赛道',616,232,16,dim);label('断层环线',922,232,16,paper,600,'right');
    label('剩余入场券',616,275,16,dim);data('16',922,275,18,paper,'right');
    rect(616,300,306,1,grid);
    label('本次消耗',680,325,14,dim);
    label('张入场券',772,325,14,dim);
    // Seven-segment tally. The centre bar is the only differing detail.
    rect(748,316,12,2,dim);rect(748,332,12,2,dim);
    rect(748,318,2,14,dim);rect(758,318,2,14,dim);
    if(paid)rect(750,324,8,2,dim);
    button(616,363,306,'再次挑战');
    label('返回大厅',768,448,15,dim,600,'center');
  }
  function confirm(){
    settle(true);
    rect(0,0,960,540,'rgba(0,0,0,.78)');
    rect(227,135,506,270,paper);
    data('CONFIRM    /    03',255,168,13,ink);
    label('使用入场券？',254,212,29,ink);
    label('将消耗 8 张入场券，确认后剩余 8 张。',255,263,18,ink,500);
    rect(255,320,172,54,'#d3d7d3');label('取消',341,348,17,ink,700,'center');
    button(440,320,265,'确认使用');
  }
  const scenes=[start,finish,()=>settle(false),start,finish,()=>settle(false),start,finish,()=>settle(false),
    start,finish,()=>settle(true),start,finish,confirm];
  const t=Math.max(0,Math.min(Number.isFinite(ms)?ms:0,30000));
  const i=Math.min(14,Math.floor(t/2000)),p=(t-i*2000)/300;
  ctx.save();
  try{
    ctx.setTransform(1,0,0,1,0,0);ctx.globalAlpha=1;ctx.globalCompositeOperation='source-over';
    ctx.filter='none';ctx.shadowColor='transparent';ctx.setLineDash([]);ctx.lineJoin='round';
    ctx.lineCap='butt';ctx.direction='ltr';ctx.textBaseline='middle';
    if(p>=1)scenes[i]();
    else{
      if(i)scenes[i-1]();else rect(0,0,960,540,ink);
      const cut=Math.floor(1000*p);
      ctx.save();ctx.beginPath();ctx.rect(0,0,cut,540);ctx.clip();scenes[i]();ctx.restore();
      rect(cut-40,0,40,540,ink);rect(cut-7,0,4,540,lime);
    }
  }finally{ctx.restore();}
}
if(typeof module!=='undefined'&&module.exports)module.exports={drawDetailDemo};
