'use strict';
(()=>{
  const $=id=>document.getElementById(id);
  const canvas=$('preview'),ctx=canvas.getContext('2d',{alpha:false,willReadFrequently:true});
  const tiny=document.createElement('canvas');
  tiny.width=128;tiny.height=72;
  const raster=tiny.getContext('2d',{alpha:false,willReadFrequently:true});
  raster.imageSmoothingQuality='high';
  const step=100,limit=3600000;
  let mode,source='demo',video,objectURL,span=30000,last=29900,seq,events,track,frontier,pos,focus;
  let counts,painted,branches,watch,byEvent,displayedFork;
  const thumbs=new Map();
  function coverage(){
    if(painted===track.length)return;
    painted=track.length;
    const bar=$('coverage'),g=bar.getContext('2d'),width=bar.width,n=track.length;
    g.clearRect(0,0,width,bar.height);
    if(!n){$('availability').textContent='等待采样';return;}
    // In a long recording each column can represent multiple samples.
    // Show uncertainty first, then motion, then stable matches.
    let color;
    for(let x=0;x<width;x++){
      const begin=Math.floor(x*n/width),end=Math.max(begin+1,Math.floor((x+1)*n/width));
      let state='stable';
      for(let j=begin;j<end;j++){
        const s=track[j].status;
        if(s==='uncertain'){state=s;break;}
        if(s==='moving')state=s;
      }
      if(color!==state){
        color=state;g.fillStyle=state==='stable'?'#121311':state==='uncertain'?'#ff7da8':'#bdbeb9';
      }
      g.fillRect(x,0,1,bar.height);
    }
    $('availability').textContent='已编号 '+counts.stable+' / '+n+' 个采样点　·　等待 '+counts.moving+'　·　无法区分 '+counts.uncertain;
  }
  let generation=0,signal=new AbortController();
  const active=()=>mode==='running'||mode==='scanning';
  const clock=ms=>[Math.floor(ms/60000),Math.floor(ms/1000)%60].map(n=>String(n).padStart(2,'0')).join(':')+'.'+Math.floor(ms%1000/100);
  const name=id=>id===null?'—':String(id).padStart(2,'0');
  const kind={miss:'猜错',hit:'命中',none:'未预测'};
  function notice(text){
    $('notice').textContent=text;
    $('notice').hidden=!text;
  }
  function controls(value){
    mode=value;document.body.dataset.mode=mode;
    const busy=mode==='loading'||mode==='error';
    $('play').textContent=active()?'暂停':pos===last&&frontier===last?'重播':'播放';
    $('play').disabled=busy;
    $('scan').textContent=frontier>=0&&frontier===last?'已分析完':mode==='scanning'?'正在分析…':'分析到结尾';
    $('scan').disabled=busy||mode==='scanning'||frontier===last;
    $('reset').disabled=busy;
    $('download').disabled=busy||active()||frontier<0;
    $('seek').disabled=busy||frontier<=0;
    $('miss').disabled=busy||!events.some(e=>e.verdict==='miss');
    $('branchNext').disabled=busy||!branches.length;
  }
  function cancel(){
    signal.abort();signal=new AbortController();return ++generation;
  }
  function unload(){
    if(video){video.pause();video.removeAttribute('src');video.load();video=null;}
    if(objectURL){URL.revokeObjectURL(objectURL);objectURL=null;}
  }
  function clear(){
    watch=createBranchWatch();branches=[];byEvent=[];displayedFork=null;
    $('fork').hidden=true;
    for(const key of ['forkTitle','forkDetail','branchPrior','branchActual'])$(key).replaceChildren();
    painted=-1;counts={stable:0,moving:0,uncertain:0};thumbs.clear();seq=createScreenSequence();events=[];track=[];frontier=-step;pos=0;focus=null;
    $('events').replaceChildren();
    const p=document.createElement('p');
    p.textContent='播放或分析录像后，这里会按时间列出稳定画面。';p.className='subtle';
    $('events').append(p);$('seek').value='0';
    $('source').textContent=source==='demo'?'内置示例 · 音轨编辑器':'我的录像 · 仅限本机';
    $('count').textContent=$('skipped').textContent='0';$('hits').textContent='0 / 0';
    ctx.fillStyle='#141414';ctx.fillRect(0,0,canvas.width,canvas.height);
    notice('');controls('loading');present();
  }
  function fail(gen){
    if(gen!==generation)return;
    cancel();unload();clear();controls('error');
    notice('无法完成解码。请重新选择可在本机浏览器中播放的 MP4、WebM 或 MOV，时长不超过一小时。');
  }
  function wait(media,type,abort){
    return new Promise((resolve,reject)=>{
      function finish(ok){
        clearTimeout(timer);
        media.removeEventListener(type,done);media.removeEventListener('error',error);
        abort.removeEventListener('abort',error);
        if(ok)resolve();else reject(Error('read-failed'));
      }
      const done=()=>finish(true),error=()=>finish(false),timer=setTimeout(error,15000);
      if(abort.aborted||media.error)return error();
      media.addEventListener(type,done);media.addEventListener('error',error);
      abort.addEventListener('abort',error,{once:true});
    });
  }
  async function frame(at,g){
    if(g!==generation)return false;
    if(source==='demo')drawReplayDemo(ctx,at);
    else{
      const v=video;
      if(v.seeking||Math.abs(v.currentTime-at/1000)>.0001){
        const ready=wait(v,'seeked',signal.signal);
        v.currentTime=at/1000;await ready;
      }
      if(g!==generation)return false;
      if(v.readyState<2)await wait(v,'loadeddata',signal.signal);
      if(g!==generation)return false;
      if(!v.videoWidth||!v.videoHeight||v.seeking||Math.abs(v.currentTime-at/1000)>.06)throw Error('frame-time');
      const k=Math.min(960/v.videoWidth,540/v.videoHeight);
      const w=Math.round(v.videoWidth*k),h=Math.round(v.videoHeight*k);
      ctx.fillStyle='#101010';ctx.fillRect(0,0,960,540);
      ctx.drawImage(v,Math.floor((960-w)/2),Math.floor((540-h)/2),w,h);
    }
    return true;
  }
  async function open(file,prime=false){
    const g=cancel();unload();source=file?'file':'demo';span=file?0:30000;last=span-step;
    clear();
    try{
      if(file){
        const v=video=document.createElement('video');
        v.muted=true;v.playsInline=true;v.preload='auto';
        objectURL=URL.createObjectURL(file);v.src=objectURL;
        if(v.readyState<2)await wait(v,'loadeddata',signal.signal);
        if(g!==generation)return;
        span=Math.floor(v.duration*1000);
        if(!Number.isSafeInteger(span)||span<step||span>limit)throw Error('duration');
        last=Math.floor((span-1)/step)*step;
      }
      if(!await frame(0,g)||g!==generation)return;
      if(prime)return run(true,true);
      controls('idle');present();
    }catch{fail(g);}
  }
  function item(e){
    const button=document.createElement('button'),key=document.createElement('b'),time=document.createElement('small');
    const marker=document.createElement('span');
    marker.className='mark '+e.verdict;
    marker.textContent=e.verdict==='hit'?'✓':e.verdict==='miss'?'×':'·';
    button.dataset.event=String(e.index);button.setAttribute('aria-current','false');
    button.setAttribute('aria-label','第 '+e.index+' 幕，'+clock(e.atMs)+'，画面 '+name(e.id)+'，'+kind[e.verdict]);
    key.textContent=name(e.id);key.append(marker);time.textContent=clock(e.atMs);
    button.append(key,time);button.addEventListener('click',()=>jump(e.atMs));
    if(e.index===1)$('events').replaceChildren();
    $('events').append(button);
  }
  function drawSmall(out,src){
    const small=out.getContext('2d',{alpha:false});
    if(src){
      small.imageSmoothingQuality='high';
      small.drawImage(src,0,0,out.width,out.height);
    }else{
      small.fillStyle='#e7e8e2';small.fillRect(0,0,out.width,out.height);
      small.fillStyle='#767872';small.fillRect(144,89,32,2);
    }
  }
  function keepVisible(){
    if(!focus)return;
    const strip=$('events'),b=focus.getBoundingClientRect(),r=strip.getBoundingClientRect();
    if(b.left<r.left||b.right>r.right)strip.scrollLeft+=b.left-r.left-(r.width-b.width)/2;
  }
  window.addEventListener('resize',keepVisible);
  // Only show evidence available at the displayed event. Jump buttons
  // navigate the analysed prefix, but never supply observations to the book.
  function presentFork(e){
    const prior=e?byEvent[e.index-1]:null;
    const known=prior?.known,branch=prior?.fresh||known||prior?.latest||null;
    $('future').dataset.stop=String(!!known);
    if(known)$('future').textContent='已见分岔，暂停预测';
    $('fork').hidden=!branch;
    if(!branch){displayedFork=null;return;}
    if(displayedFork?.event===e.index)return;
    displayedFork={event:e.index,branch};
    const {a,b,actual,prior:usual,repetitions,index,priorMs,atMs}=branch;
    const when=prior.fresh?'第一次出现不同走向':known?'这里走过两条路':'此前发现的分岔';
    $('forkTitle').textContent=when+'　'+name(a)+' → '+name(b);
    $('forkDetail').textContent='之前 '+repetitions+' 次都接着出现 '+name(usual)+'，第 '+index+' 幕却出现了 '+name(actual)+'。'+
      (known&&!prior.fresh?'现在还没看到下一幕，需要重新判断。':'点时间，对照上一次和这一次。');
    for(const [button,at,id] of [[$('branchPrior'),priorMs,usual],[$('branchActual'),atMs,actual]]){
      const time=document.createElement('b');
      time.textContent=clock(at);
      button.replaceChildren('画面 '+name(id),time);
      button.setAttribute('aria-current',String(e.atMs===at));
    }
  }
  function present(){
    const data=track[pos/step],e=data?.id?events[data.index-1]:undefined;
    $('seek').max=String(Math.max(step,frontier));$('seek').value=String(pos);
    $('seek').setAttribute('aria-valuetext',clock(pos));
    $('clock').textContent=clock(pos)+' / '+clock(span);
    $('position').textContent=e?'第 '+e.index+' 幕　/　'+clock(e.atMs):'当前画面';
    $('expected').textContent=name(e?.expected??null);
    $('actual').textContent=name(e?.id??null);
    $('expected').className=e?.expected?'':'weak';
    $('actual').className=e?'':'weak';
    drawSmall($('expectedShot'),e?.expected?thumbs.get(e.expected):null);
    drawSmall($('actualShot'),e?canvas:null);
    $('future').textContent=e?.next?'画面 '+name(e.next):'暂不预测';
    $('status').dataset.kind=e?.verdict||'none';
    $('status').textContent=e?kind[e.verdict]:data?.status==='uncertain'?'无法区分':data?'等待稳定':'尚未分析';
    let text='播放录像或选择“分析到结尾”，观察器会按时间顺序读取画面。';
    if(e){
      const pair=e.from?name(e.from)+' → '+name(e.id):name(e.id);
      if(e.verdict==='miss')text='上一幕预期会进入 '+name(e.expected)+'，实际出现 '+name(e.id)+'。相同上下文已有两种走向，下次会停猜。';
      else if(e.next)text='在此之前，'+pair+' 之后有 '+e.support+' 次都出现 '+name(e.next)+'。先记下这个预测，等下一幕再核对。';
      else if(byEvent[e.index-1].known||e.support>=2)text='此前在 '+pair+' 之后出现过不同画面。只看这两幕，无法确定接下来会发生什么。';
      else text=(e.verdict==='hit'?'这次猜对了。':'')+'过去在 '+pair+' 之后有 '+e.support+' 次可参考的相同走向。至少要两次一致才预测。';
    }else if(data)text=data.status==='uncertain'?'多种画面都相似，或已达到 64 种画面的记忆上限。这次不登记，也不跨过它继续预测。':'正在等画面稳定。短暂的过渡不会单独记成一个新画面。';
    $('explain').textContent=text;
    presentFork(e);
    const selected=e?$('events').children[e.index-1]:null;
    if(focus!==selected){
      focus?.setAttribute('aria-current','false');focus=selected;
      if(focus){
        focus.setAttribute('aria-current','true');
        keepVisible();
      }
    }
    coverage();
    const s=seq.totals(),checked=s.hits+s.misses;
    $('count').textContent=s.events;
    $('hits').textContent=s.hits+' / '+checked;
    $('skipped').textContent=s.edges-checked;
    $('denominator').textContent='已分析部分共 '+s.edges+' 次连续转场。未预测不计入命中分母，断点不连算。';
    $('progress').textContent= '已分析 '+clock(frontier>=0&&frontier===last?span:Math.max(0,frontier))+'　·　'+s.states+' 种画面　·　'+s.breaks+' 处中断';
  }
  async function jump(t){
    if(mode==='loading'||mode==='error')return;
    const g=cancel(),at=Math.min(frontier,Math.max(0,Math.round(t/step)*step));
    controls('paused');
    try{
      if(at<0||!await frame(at,g)||g!==generation)return;
      pos=at;present();controls(frontier===last?'done':'paused');
    }catch{fail(g);}
  }
  async function reset(){
    if(mode==='error'||mode==='loading')return;
    const g=cancel();
    clear();
    try{
      if(!await frame(0,g)||g!==generation)return;
      controls('idle');present();
    }catch{fail(g);}
  }
  async function run(fast,prime=false){
    const g=cancel();controls(fast?'scanning':'running');
    notice('');
    let at=fast?frontier+step:frontier<0||pos===last?0:pos+step;
    try{
      let update=performance.now();
      while(at<=last){
        const start=performance.now();
        if(!await frame(at,g)||g!==generation)return;
        pos=at;
        if(at>frontier){
          if(at!==frontier+step)throw Error('invalid-prefix');
          raster.drawImage(canvas,0,0,128,72);
          const row=seq.observe({atMs:at,rgba:raster.getImageData(0,0,128,72).data});
          if(row.event){
            if(row.event.novel){
              const thumb=document.createElement('canvas');thumb.width=320;thumb.height=180;
              drawSmall(thumb,canvas);thumbs.set(row.event.id,thumb);
            }
            const fork=watch.observe(row.event);
            if(fork)branches.push(fork);
            byEvent.push({known:watch.peek(),fresh:fork,latest:branches.at(-1)});
            events.push(row.event);item(row.event);
          }
          counts[row.status]++;
          track.push({index:events.length,id:row.id,status:row.status});
          frontier=at;
        }
        if(!fast||start-update>=80){
          present();controls(fast?'scanning':'running');update=start;
          if(fast)await new Promise(res=>setTimeout(res,0));
        }
        at+=step;
        if(!fast&&at<=last)await new Promise(res=>setTimeout(res,Math.max(0,step-(performance.now()-start))));
        if(g!==generation)return;
      }
      const miss=events.find(e=>e.verdict==='miss');
      if(prime&&miss){
        if(!await frame(miss.atMs,g)||g!==generation)return;
        pos=miss.atMs;
      }
      controls('done');present();
      if(!events.length)notice('没有找到满足稳定条件的画面。可换一段停留更久、画面变化较小的录像。');
      else if(seq.totals().rejected)notice('有 '+seq.totals().rejected+' 个稳定片段无法可靠分配编号，已中断对应预测。');
    }catch{fail(g);}
  }
  $('play').onclick=()=>{
    if(active()){cancel();controls('paused');present();void jump(pos);return;}
    void run(false);
  };
  $('scan').onclick=()=>run(true);
  $('demo').onclick=()=>open(null);
  $('reset').onclick=reset;
  $('seek').oninput=()=>jump(Number($('seek').value));
  $('miss').onclick=()=>{
    const m=events.filter(e=>e.verdict==='miss');
    if(m.length)jump((m.find(e=>e.atMs>pos)||m[0]).atMs);
  };
  $('branchNext').onclick=()=>{
    if(branches.length)jump((branches.find(b=>b.atMs>pos)||branches[0]).atMs);
  };
  $('branchPrior').onclick=()=>{if(displayedFork)jump(displayedFork.branch.priorMs);};
  $('branchActual').onclick=()=>{if(displayedFork)jump(displayedFork.branch.atMs);};
  $('file').onchange=()=>{
    const f=$('file').files[0];$('file').value='';
    if(f)open(f);
  };
  $('download').onclick=()=>{
    if(active()||frontier<0)return;
    const result={schema:'reflexloop-observation-v1',source,sampleMs:step,throughMs:frontier,
      complete:frontier===last,totals:seq.totals(),sampleCounts:counts,events,branches};
    const link=document.createElement('a');
    link.href=URL.createObjectURL(new Blob([JSON.stringify(result,null,2)+'\n'],{type:'application/json'}));
    link.download='reflexloop-observations.json';link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),3000);
  };
  window.addEventListener('pagehide',()=>{cancel();unload();});
  void open(null,true);
})();
