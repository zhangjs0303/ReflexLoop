'use strict';

// Self-contained, silent drawing source. The only output is the canvas.
function drawReplayDemo(ctx,ms){
  const black='#0d0f10',base='#17191b',surface='#202225',edge='#383b3e',grid='#2c2f32';
  const white='#f4f5f2',silver='#c2c6c8',muted='#9da2a6',lime='#caff51',pink='#ff75ad';
  const mono='Menlo, Consolas, monospace',sans='Arial, Helvetica, sans-serif';
  const tau=Math.PI*2;
  function box(x,y,w,h,color){
    ctx.fillStyle=color;ctx.fillRect(x,y,w,h);
  }
  function text(s,x,y,size,color=white,weight=400,align='left',family=sans){
    ctx.font=weight+' '+size+'px '+family;ctx.textAlign=align;ctx.fillStyle=color;
    ctx.fillText(s,x,y);
  }
  function number(s,x,y,align='left',color=silver,size=13){
    text(s,x,y,size,color,400,align,mono);
  }
  function path(points,color,thick=1.5,fill=false){
    ctx.beginPath();
    for(let i=0;i<points.length;i+=2){
      if(i)ctx.lineTo(points[i],points[i+1]);else ctx.moveTo(points[i],points[i+1]);
    }
    if(fill){ctx.fillStyle=color;ctx.fill();}
    else{ctx.strokeStyle=color;ctx.lineWidth=thick;ctx.stroke();}
  }
  function circle(x,y,r,color){
    ctx.beginPath();ctx.arc(x,y,r,0,tau);ctx.fillStyle=color;ctx.fill();
  }
  function outline(x,y,w,h,color=edge){
    ctx.strokeStyle=color;ctx.lineWidth=1;ctx.strokeRect(x+.5,y+.5,w-1,h-1);
  }
  function chevron(x,y,color=muted){
    path([x-4,y-2,x,y+2,x+4,y-2],color);
  }
  function fileIcon(x,y,color){
    path([x,y,x+10,y,x+15,y+5,x+15,y+19,x,y+19,x,y],color);
    path([x+10,y,x+10,y+6,x+15,y+6],color);
  }
  function waveformIcon(x,y,color){
    [5,11,17,8,13,5].forEach((h,i)=>box(x+i*3,y-Math.floor(h/2),1.7,h,color));
  }
  function play(x,y,size,color){
    path([x,y-size,x+size*1.6,y,x,y+size],color,1,true);
  }
  function arrow(x,y,color){
    path([x-6,y+6,x+6,y-6],color,2);
    path([x-4,y-6,x+6,y-6,x+6,y+4],color,2);
  }
  function meter(x,y,width,levels){
    for(let j=0;j<2;j++)for(let i=0;i<32;i++){
      const block=Math.floor(width/32);
      box(x+i*block,y+j*7,block-1,5,i>=levels[j]?edge:i>=22?lime:silver);
    }
  }
  function chrome(active){
    box(0,0,960,540,base);
    box(0,0,960,57,black);
    for(let i=0;i<4;i++)path([23+i*6,36,29+i*6,20],i===3?lime:white,3);
    text('Mica Bay',65,29,18,white,700);
    chevron(161,29);
    box(283,15,1,26,edge);
    path([322,21,311,28,322,35],silver,1.7,true);box(309,21,2,14,silver);
    box(348,22,12,12,silver);
    play(390,28,8,white);
    circle(435,28,6,muted);
    number('017.01.00',476,29,'left',white,17);
    box(603,15,1,26,edge);
    number('124.0',634,29,'left',white,15);text('BPM',685,29,11,muted,700);
    number('4/4',755,29,'left',white,15);
    box(817,15,1,26,edge);
    number('48 kHz',891,29,'center',silver,14);
    box(0,57,960,42,'#141618');
    box(0,98,960,1,edge);
    ['Tracks','Mixer','Export'].forEach((s,i)=>{
      const x=25+i*126,c=active===i?white:muted;
      if(i===0)waveformIcon(x,78,c);
      if(i===1)for(let j=0;j<3;j++){
        box(x+j*6,70,1,16,c);box(x+j*6-2,[74,80,72][j],5,3,c);
      }
      if(i===2)arrow(x+7,78,c);
      text(s,x+26,79,15,c,600);
      if(active===i)box(x,96,88,3,lime);
    });
    text('SESSION',817,79,11,muted,700);
    number('04',935,79,'right',silver);
    box(0,500,960,40,black);
    box(0,500,960,1,edge);
    circle(27,520,3.5,lime);text('Audio engine',42,521,13,silver,600);
    number('128 samples',159,521,'left',muted,12);
    text('Stereo out',607,521,13,silver,600);
    meter(691,514,160,[25,23]);number('−3.2 dB',935,521,'right',silver);
  }
  // A rhythmic envelope and fixed harmonics produce the same stereo peaks
  // at any frame rate. There is no temporal dithering or external audio.
  function wave(x,y,w,h,channel,played=0){
    const accents=[1,.45,.72,.34,.85,.58,.44,.81,.97,.47,.73,.36,.88,.62,.83,.38];
    for(let j=0;j<w;j++){
      const phase=j*16/w,b=Math.floor(phase),u=phase-b;
      const energy=accents[b]*(.2+.8*Math.exp(-u*2.7))+
        .15*Math.pow(Math.sin(phase*2.9),2)+.05;
      const z=phase+channel*.081;
      const teeth=.63+.14*Math.sin(z*77)+.16*Math.cos(z*193)+.07*Math.sin(z*43);
      const top=Math.ceil(h*energy*teeth);
      const bottom=Math.ceil(h*energy*(teeth*.85+.13+.08*Math.sin(z*151)));
      box(x+j,y-top,1,top+bottom,j<played?lime:white);
    }
  }
  function graph(x,y,w,h,divisions){
    box(x,y,w,h,black);
    for(let i=1;i<divisions*2;i++){
      box(x+Math.floor(i*w/(divisions*2)),y,1,h,i%2?surface:grid);
    }
    for(let i=1;i<8;i++)box(x,y+Math.floor(i*h/8),w,1,i%2?surface:grid);
  }
  function library(){
    chrome(0);
    box(0,99,236,401,'#141618');box(235,99,1,401,edge);
    text('Audio files',24,135,22,white,600);
    number('06',209,135,'right',muted);
    ['Soft kick','Trace clap','Low tide','Blue glass','Sea foam','Room print'].forEach((s,i)=>{
      const y=183+41*i,active=i===3,c=active?lime:silver;
      if(active){box(12,y-19,211,38,'#293028');box(12,y-19,3,38,lime);}
      waveformIcon(26,y,c);text(s,58,y+1,15,c,active?700:400);
      number(['0:02','0:01','0:16','0:08','0:12','0:24'][i],209,y+1,'right',active?lime:muted,12);
    });
    outline(24,436,187,38,'#55595e');
    text('+   Import audio',117,456,14,white,600,'center');
    text('Blue glass.wav',264,134,24,white,600);
    number('Stereo   /   48 kHz   /   24 bit',265,160,'left',muted,12);
    box(795,121,140,38,lime);text('+   Add track',865,141,15,black,700,'center');
    const x=264,w=672;
    for(let i=0;i<=8;i++)number(i+'s',x+84*i,193,i===8?'right':'left',muted,11);
    graph(x,207,w,214,8);
    for(let i=0;i<2;i++){
      const y=260+107*i;
      box(x,y,w,1,edge);
      wave(x,y,w,50,i,154);
      text(i?'R':'L',271,222+107*i,11,muted,700);
    }
    box(x,314,w,1,edge);
    box(x+154,205,1,216,lime);
    path([x+149,204,x+160,204,x+154,212],lime,1,true);
    circle(282,457,17,surface);play(278,457,6,white);
    number('00:01.833',315,458,'left',white,16);
    number('/  00:08.000',413,458,'left',muted);
    text('Gain',779,458,14,muted,500);
    box(824,440,112,34,surface);
    number('0.0 dB',880,458,'center',white,14);
  }
  function pan(x,y,angle){
    circle(x,y,18,black);circle(x,y,15,'#35383b');circle(x,y,13,'#2a2c2f');
    path([x+Math.sin(angle)*5,y-Math.cos(angle)*5,x+Math.sin(angle)*13,y-Math.cos(angle)*13],white,2);
    box(x-1,y-22,2,3,muted);
  }
  function mixer(){
    chrome(1);
    text('Mix console',24,134,24,white,600);
    text('Routing',744,135,14,muted,600);
    box(810,116,126,34,surface);text('Stereo out',823,134,14,white,600);chevron(918,133);
    const tracks=['Kick','Clap','Bass','Glass','Pad','Air','Room','Master'];
    const level=[34,24,30,37,26,18,22,39],db=['−4.0','−9.6','−5.8','−2.5','−8.0','−13.1','−10.0','0.0'];
    tracks.forEach((name,i)=>{
      const selected=i===3,master=i===7,x=24+114*i+(master?8:0),w=master?106:108;
      const c=selected||master?lime:white;
      box(x,169,w,312,selected?'#292e2b':master?'#25282b':surface);
      box(x,169,w,2,selected?lime:master?white:'#46494d');
      text(name,x+12,192,16,selected?lime:white,600);
      number(master?'Σ':'0'+(i+1),x+w-11,192,'right',muted,11);
      pan(x+32,234,[0,.25,0,-.8,.63,-.4,1.05,0][i]);
      number(['C','R8','C','L24','R18','L12','R32','C'][i],x+78,234,'center',silver,12);
      const top=265;
      box(x+26,top,10,136,black);
      for(let j=0;j<=16;j++)box(x+42,top+Math.round(j*8.4),j%4?5:11,1,j%4?'#51555a':muted);
      for(let ch=0;ch<2;ch++)for(let j=0;j<45;j++){
        const lit=j<level[i]-(ch?(i%3+1):0);
        box(x+67+ch*9,top+133-3*j,7,2,lit?(selected||master?lime:j>30?white:'#b7bec1'):black);
      }
      const f=top+127-Math.round(level[i]*2.65);
      box(x+16,f-11,30,25,black);
      box(x+17,f-10,28,21,c);
      box(x+17,f-9,28,7,selected||master?'#e1ff9c':'#d2d5d7');
      box(x+17,f,28,2,black);
      number(db[i]+' dB',x+w/2,421,'center',c,13);
      if(master){
        box(x+11,442,w-22,25,black);text('OUT',x+w/2,455,12,white,700,'center');
      }else for(let j=0;j<2;j++){
        box(x+12+44*j,442,40,25,black);text(j?'S':'M',x+32+44*j,455,12,silver,700,'center');
      }
    });
  }
  function exportView(){
    chrome(2);
    text('Export audio',25,134,25,white,700);
    text('FULL SESSION',932,134,12,muted,700,'right');
    box(24,171,514,307,surface);
    fileIcon(46,196,silver);text('Mica Bay.wav',77,207,21,white,600);
    number('24.6 MB',515,207,'right',muted);
    graph(45,243,472,109,8);wave(45,297,472,48,1);
    number('00:00.000',45,369,'left',muted,12);
    number('01:29.600',517,369,'right',muted,12);
    box(45,395,472,1,edge);
    text('Save to',46,436,15,muted,500);
    box(133,417,384,37,black);
    path([150,442,150,429,157,429,160,432,168,432,168,442,150,442],silver);
    text('Exports',183,436,15,white,600);chevron(497,436);
    const x=573;
    text('File format',x,185,15,silver,600);
    ['WAV','AIFF','MP3'].forEach((v,i)=>{
      const l=x+121*i;
      box(l,207,118,38,i?surface:white);
      text(v,l+59,227,15,i?muted:black,700,'center');
    });
    ['Sample rate','Bit depth','Channels'].forEach((s,i)=>{
      const y=280+i*47;
      text(s,x,y,15,silver,500);
      text(['48 kHz','24 bit','Stereo'][i],905,y,15,white,600,'right');
      chevron(923,y);
      box(x,y+23,360,1,edge);
    });
    box(x,427,360,51,lime);
    text('Export audio',x+20,453,17,black,700);arrow(905,452,black);
  }
  function confirmView(){
    exportView();
    box(0,0,960,540,'rgba(0,0,0,.76)');
    box(220,141,520,258,'#222527');outline(220,141,520,258,'#595c60');
    fileIcon(253,177,pink);
    text('FILE CONFLICT',281,187,12,pink,700);
    text('Replace existing file?',251,232,28,white,700);
    text('Mica Bay.wav already exists in Exports.',252,270,17,white,500);
    text('Replacing it will overwrite the previous mix.',252,296,16,silver);
    outline(442,332,116,41,'#6a6e72');text('Cancel',500,353,15,white,600,'center');
    box(570,332,138,41,pink);text('Replace',639,353,15,black,700,'center');
  }
  const sequence=[library,mixer,exportView,library,mixer,exportView,library,mixer,exportView,
    library,mixer,confirmView,library,mixer,exportView];
  const time=Math.max(0,Math.min(Number.isFinite(ms)?ms:0,30000));
  const index=Math.min(sequence.length-1,Math.floor(time/2000));
  const phase=(time-index*2000)/300;
  ctx.save();
  try{
    ctx.setTransform(1,0,0,1,0,0);
    ctx.globalAlpha=1;ctx.globalCompositeOperation='source-over';ctx.filter='none';
    ctx.shadowColor='transparent';ctx.setLineDash([]);ctx.lineJoin='round';ctx.lineCap='butt';
    ctx.direction='ltr';ctx.textBaseline='middle';
    if(phase>=1)sequence[index]();
    else{
      if(index)sequence[index-1]();else box(0,0,960,540,black);
      const x=-140+1240*phase*phase*(3-2*phase);
      ctx.save();
      ctx.beginPath();ctx.rect(-160,0,x+160,540);ctx.clip();
      sequence[index]();
      ctx.restore();
      const shade=ctx.createLinearGradient(x-140,0,x+140,0);
      shade.addColorStop(0,'rgba(0,0,0,0)');shade.addColorStop(.39,'black');
      shade.addColorStop(.61,'black');shade.addColorStop(1,'rgba(0,0,0,0)');
      box(x-140,0,280,540,shade);
    }
  }finally{ctx.restore();}
}
if(typeof module!=='undefined'&&module.exports)module.exports={drawReplayDemo};
