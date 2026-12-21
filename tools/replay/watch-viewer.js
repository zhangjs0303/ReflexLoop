'use strict';
(()=>{
  const $=id=>document.getElementById(id);
  const set=(id,v)=>{const text=String(v);if($(id).textContent!==text)$(id).textContent=text;};
  const canvas=$('preview'),ctx=canvas.getContext('2d',{alpha:false,willReadFrequently:true});
  const small=document.createElement('canvas');
  small.width=128;small.height=72;
  const raster=small.getContext('2d',{alpha:false,willReadFrequently:true});
  raster.imageSmoothingQuality='high';
  const width=960,height=540;
  const number=i=>i===null?'—':String(i).padStart(2,'0');
  const clock=ms=>number(Math.floor(ms/60000))+':'+number(Math.floor(ms/1000)%60)+'.'+Math.floor(ms%1000/100);
  let phase,reader,book,report,timer,limit,sourceKind,generation=0;
  let lastFrame,firstAt,lastAt,n,entered,alertCount,stable,markUntil=0,notice,visit,box,drag;
  const whole={x:0,y:0,w:width,h:height};
  const issues={branch:'相同的前两幕，出现了另一种走向',known:'再次遇到有歧义的画面',miss:'实际画面和上次预测不同',detail:'相同编号出现了新细节'};
  const reasons={unsupported:'浏览器没有可用的窗口共享接口。可以先播放合成示例。',
    denied:'已取消或未取得共享授权。', 'capture-error':'没有取得窗口。请检查浏览器的窗口录制权限。',
    'window-only':'只接受单个窗口。已丢弃整屏、标签页或无法确认的来源。',
    ended:'窗口来源已结束。',muted:'窗口视频已暂停，已结束本次观察。',resized:'窗口尺寸发生变化，请重新选择。',
    'video-error':'视频无法解码或缺失有效帧。','frame-error':'当前画面无法处理。',hidden:'观察页已隐藏，本次共享已结束。',
    limit:'已达到单次观察上限。',stale:'长时间没有新帧，已结束本次观察。',user:'已停止。',done:'合成示例播放完毕。'};
  function callout(title,body,tone='plain'){
    set('result',title);set('reason',body);$('callout').dataset.tone=tone;
  }
  function state(mode){
    phase=mode;document.body.dataset.mode=mode;
    const demo=sourceKind==='demo',active=['asking','preview','live'].includes(mode);
    $('connect').hidden=$('demo').hidden=active;
    $('start').hidden=$('whole').hidden=mode!=='preview';
    $('stop').hidden=!active;
    $('download').disabled=active||!report?.sampleCount;
    $('clear').disabled=mode!=='stopped';
    set('stop',mode==='asking'?'取消':demo?'停止示例':'结束共享');
    set('phase',({idle:'尚未连接',asking:'正在等待选择',preview:'已共享 · 预览中',live:demo?'合成示例播放中':'已共享 · 观察中',stopped:'已停止'})[mode]);
  }
  function wipe(){
    ctx.fillStyle='#101213';ctx.fillRect(0,0,width,height);
    raster.fillStyle='#101213';raster.fillRect(0,0,128,72);
    $('selection').hidden=$('lastChange').hidden=$('review').hidden=true;
    if(drag&&canvas.hasPointerCapture(drag.id))canvas.releasePointerCapture(drag.id);
    drag=box=null;
  }
  function reset(){
    generation++;
    clearInterval(timer);clearTimeout(limit);
    book?.clear();book=reader=report=null;
    sourceKind=null;lastFrame=firstAt=lastAt=markUntil=null;
    n=entered=alertCount=stable=0;notice=visit=null;
    wipe();$('start').disabled=false;
    for(const key of ['samples','eventsCount','alertCount'])set(key,0);
    set('clock','00:00.0');set('current','—');set('next','—');set('state','等待开始');
    set('coverage','画面稳定后才编号。编号相同也可能需要重新判断。');
    set('familiar','尚未登记画面');set('region','整个窗口');set('rate','无输入');
    const empty=document.createElement('li');empty.textContent='观察开始后，这里会依次显示稳定画面。';
    empty.style.cssText='border:0;line-height:1.6;font-family:inherit;font-size:14px;font-weight:400;padding:0;color:#575a53';
    for(const key of ['scope','outcome','example'])set(key,'');
    $('recent').replaceChildren(empty);$('log').replaceChildren();
    state('idle');set('source','尚无共享画面');
    set('instruction','选一个不含私人信息的应用窗口，保持本页可见。预览时可以框选区域。');
    callout('从一个窗口开始','只读当前画面和历史变化。也可以先播放 30 秒的合成示例。');
  }
  function review(){
    report.review=reviewObservation(report);
    const {forecasts,matched,changed,unjudged,example:e}=report.review;
    set('scope','转场复盘　/　预测 '+forecasts+' 次，未判断 '+unjudged+' 次');
    set('outcome',forecasts?matched+' 次相符，'+changed+' 次需核对':'还没有可核对的预测');
    let text='相符只表示画面符合预期。动作是否合适，还要看当时的目标。';
    if(!forecasts)text='相同的前两幕需要重复走向同一幕。持续动画或断帧会打断记录。';
    if(e)text=clock(e.atMs)+'　'+(e.id!==e.expected?
      '预计进入 '+number(e.expected)+'，实际到了 '+number(e.id)+'。':
      '编号 '+number(e.id)+' 预测正确，'+(e.kind==='detail'?'但局部画面变了。':'但这幕有歧义。'));
    set('example',text);
    $('review').hidden=false;
  }
  function stop(reason){
    if(!['asking','preview','live'].includes(phase))return;
    generation++;
    clearInterval(timer);clearTimeout(limit);
    const r=reader;reader=null;r?.stop(reason);
    const finished=sourceKind==='demo';
    report=book?{schema:'reflexloop-watch-v1',source:sourceKind,throughMs:lastAt??0,...book.report()}:null;
    book?.clear();book=null;wipe();
    set('source',finished?'示例已停止':'未共享窗口');
    set('current','—');set('next','—');set('familiar','画面已清除');set('state','已停止');
    set('rate','无输入');set('region','未观察');
    state('stopped');
    if(report?.sampleCount)review();
    const message=reasons[reason]||reasons.user;
    set('instruction',message+(report?.sampleCount?' 可导出本次数字记录。再次开始会清空当前记录。':' 没有采样记录。'));
    callout(report?.sampleCount?'本次观察已结束':'没有开始观察',
      report?.sampleCount?'共登记 '+entered+' 幕，出现 '+alertCount+' 次提醒。没有给出预测时也会提醒。':message);
  }
  function choose(rect){
    box=rect;
    const sel=$('selection');
    sel.hidden=!rect;
    if(!rect){set('region','整个窗口');return;}
    Object.assign(sel.style,{left:rect.x/width*100+'%',top:rect.y/height*100+'%',
      width:rect.w/width*100+'%',height:rect.h/height*100+'%'});
    set('region','已框选 · '+Math.max(1,Math.round(100*rect.w*rect.h/(width*height)))+'%');
  }
  function position(e){
    const r=canvas.getBoundingClientRect();
    return {x:Math.round(Math.max(0,Math.min(width,(e.clientX-r.left)*width/r.width))),
      y:Math.round(Math.max(0,Math.min(height,(e.clientY-r.top)*height/r.height)))};
  }
  canvas.onpointerdown=e=>{
    if(phase!=='preview'||drag||e.button!==0||!e.isPrimary)return;
    canvas.setPointerCapture(e.pointerId);
    drag={...position(e),id:e.pointerId,prior:box};
    $('start').disabled=true;
  };
  canvas.onpointermove=e=>{
    if(!drag||e.pointerId!==drag.id)return;
    const p=position(e);
    choose({x:Math.min(drag.x,p.x),y:Math.min(drag.y,p.y),w:Math.abs(drag.x-p.x),h:Math.abs(drag.y-p.y)});
  };
  canvas.onpointercancel=canvas.onlostpointercapture=canvas.onpointerup=e=>{
    if(!drag||e.pointerId!==drag.id)return;
    if(e.type==='pointerup')canvas.onpointermove(e);
    if(e.type!=='pointerup'||box.w<24||box.h<16)choose(drag.prior);
    drag=null;$('start').disabled=false;
  };
  $('whole').onclick=()=>{if(phase==='preview'&&!drag)choose(null);};
  function paint(video,rect){
    const w=video.videoWidth,h=video.videoHeight;
    const factor=Math.min(width/w,height/h),fw=w*factor,fh=h*factor;
    const dx=(width-fw)/2,dy=(height-fh)/2;
    const x=Math.max(dx,rect.x),y=Math.max(dy,rect.y);
    const sw=Math.min(dx+fw,rect.x+rect.w)-x,sh=Math.min(dy+fh,rect.y+rect.h)-y;
    if(sw<2||sh<2)return false;
    const k=Math.min(width/sw,height/sh);
    ctx.fillStyle='#101213';ctx.fillRect(0,0,width,height);
    ctx.drawImage(video,(x-dx)/factor,(y-dy)/factor,sw/factor,sh/factor,(width-sw*k)/2,(height-sh*k)/2,sw*k,sh*k);
    return true;
  }
  function remember(row,at){
    if(row.event){
      if(!entered)$('recent').replaceChildren();
      const bar=$('recent'),item=document.createElement('li'),time=document.createElement('small');
      if(visit)visit.classList.remove('now');
      item.className='now';time.textContent=clock(at);item.append(number(row.id),time);visit=item;
      bar.append(item);if(bar.children.length>14)bar.firstChild.remove();
      bar.scrollLeft=bar.scrollWidth;
      set('eventsCount',++entered);notice=null;
    }
    if(row.alert){
      const a=row.alert;
      notice=a;visit?.classList.add('issue');
      const li=document.createElement('li'),time=document.createElement('span');
      time.className='tick';time.textContent=clock(at);
      li.append(time,issues[a.kind]+'　·　'+number(a.id));
      const log=$('log');log.prepend(li);
      if(log.children.length>4)log.lastChild.remove();
      set('alertCount',++alertCount);
      if(a.kind==='detail'){
        const marker=$('lastChange');
        marker.style.left=Math.max(0,Math.min(95,(a.x+a.width/2)*100/width-2.5))+'%';
        marker.style.top=Math.max(0,Math.min(92,(a.y+a.height/2)*100/height-4))+'%';
        markUntil=at+1200;
      }
    }
    $('lastChange').hidden=!(notice?.kind==='detail'&&row.id===notice.id&&at<markUntil);
    set('current',number(row.id));set('next',row.blocked?'—':number(row.next));
    set('state',row.status==='stable'?'已稳定':row.status==='moving'?'等待稳定':'无法区分');
    set('familiar',row.id===null?'未登记当前帧':row.recognitions?'之前见过 '+row.recognitions+' 次':'首次进入');
    if(row.status!=='stable')callout('等画面稳定',row.status==='uncertain'?'编号有歧义或记忆已满，已断开当前上下文。':'先观察变化。动画或采样稀疏都可能使画面无法编号。');
    else if(row.blocked)callout(notice?issues[notice.kind]:'刚刚遇到变化，暂停预测',
      notice?.kind==='detail'?'粉框提示差异位置。请重新核对数字、按钮或提示内容。':'近期画面已有不同走向，不能只按过去的顺序判断。','warn');
    else if(row.next!==null)callout('此前都走向 '+number(row.next),'接下来还要核对实际画面。这只是一条画面预测。','seen');
    else if(row.recognitions)callout('又看到了 '+number(row.id),'记录到了相似的画面，继续观察它后面出现什么。','seen');
    else callout('记住了这张画面','再遇到相同画面时，工具会检查细节有没有变化。');
    if(row.status==='stable')stable++;
    set('coverage','已编号 '+stable+' / '+n+' 个采样点。未编号的时段可能包含动画或采样中断。');
  }
  function sample(at){
    if(lastAt!==null&&at-lastAt<80)return;
    if(n>=6000||at>=300000)return stop('limit');
    raster.drawImage(canvas,0,0,128,72);
    const row=book.observe({atMs:at,rgba:raster.getImageData(0,0,128,72).data,detail:ctx.getImageData(0,0,width,height).data});
    lastAt=at;set('clock',clock(at));set('samples',++n);
    set('rate',at>=1000?((n-1)*1000/at).toFixed(1)+' 样本 / 秒':'采样中');
    remember(row,at);
  }
  function frame(video,now){
    lastFrame=performance.now();
    if(phase==='asking'){
      state('preview');set('source','共享窗口 · 预览');
      set('instruction','在画面上拖动框选稳定区域，或直接开始观察整个窗口。预览已共享，尚不计入学习。');
      set('rate','预览中');callout('检查观察范围','尽量保留操作相关的数字、按钮和异常提示。框外的变化不会被检测。');
    }
    if(phase==='preview'){paint(video,whole);return;}
    if(phase!=='live')return;
    firstAt??=now;
    const at=Math.round(now-firstAt);
    if(lastAt!==null&&at-lastAt<80)return;
    if(!paint(video,box||whole))return stop('frame-error');
    sample(at);
  }
  function begin(){
    book=createLiveHistory();state('live');
    set('source',sourceKind==='demo'?'合成示例 · 赛后结算':box?'观察中 · 框选区域':'观察中 · 整个窗口');
    set('instruction',sourceKind==='demo'?'留意第 12 幕的入场券和第 15 幕的弹窗。示例使用合成时钟。':'请保持观察页可见。窗口尺寸变化、离开本页或满五分钟都会停止共享。');
    $('selection').hidden=true;
    ctx.fillStyle='#101213';ctx.fillRect(0,0,width,height);
    set('rate','等待新帧');
    callout('等待新帧','只有新到达的帧才会计入观察。');
  }
  $('connect').onclick=e=>{
    if(!e.isTrusted||!['idle','stopped'].includes(phase))return;
    reset();sourceKind='window';state('asking');const g=generation;
    set('instruction','请在系统选择器中选择一个窗口。整个屏幕或浏览器标签页不会被接收。');
    callout('请确认窗口来源','没有可用的单窗口视频时会立即停止。');
    reader=createWindowSource({onFrame(video,now){if(g===generation)frame(video,now);},
      onStop(reason){if(g===generation)stop(reason);}});
    lastFrame=performance.now();
    timer=setInterval(()=>{
      const wait=performance.now()-lastFrame;
      if(phase==='asking'&&wait>60000)return stop('stale');
      if(phase==='asking')return;
      if(wait>12000)return stop('stale');
      if(wait>350&&phase==='live'){
        $('lastChange').hidden=true;set('state','等待新帧');set('current','—');set('next','—');
        set('rate','帧流中断');set('familiar','未登记当前帧');callout('没有新帧','先前的判断已暂停。不会把静止的预览重复计为证据。');
      }
    },150);
    limit=setTimeout(()=>stop('limit'),300000);
    void reader.start();
  };
  $('start').onclick=()=>{if(phase==='preview'&&!drag)begin();};
  $('stop').onclick=()=>stop('user');
  $('clear').onclick=()=>{if(phase==='stopped')reset();};
  $('demo').onclick=()=>{
    if(!['idle','stopped'].includes(phase))return;
    reset();sourceKind='demo';begin();let at=0;
    function tick(){
      if(at>=30000)return stop('done');
      try{drawDetailDemo(ctx,at);sample(at);at+=100;}catch{stop('frame-error');}
    }
    timer=setInterval(tick,100);tick();
  };
  $('download').onclick=()=>{
    if(phase!=='stopped'||!report?.sampleCount)return;
    const a=document.createElement('a');
    const url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)+'\n'],{type:'application/json'}));
    a.href=url;a.download='reflexloop-watch.json';a.click();
    setTimeout(()=>URL.revokeObjectURL(url),3000);
  };
  window.addEventListener('pagehide',()=>stop('hidden'));
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stop('hidden');});
  window.addEventListener('keydown',e=>{if(e.key==='Escape')stop('user');});
  reset();
  drawDetailDemo(ctx,4600);set('source','合成示例 · 静帧');
})();
