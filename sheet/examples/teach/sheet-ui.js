(function(){
  'use strict';
  const by=id=>document.getElementById(id);
  const connected=false; // host-mode
  let exposed=null;
  const c=SheetPractice.create(), grid=by('grid'), entry=by('entry');
  const sample=['订单号\t城市\t品名\t数量','1708\t杭州\t立式台灯\t1','1708\t\t磨砂灯罩\t2',
    '1708\t\t铜色灯座\t1','1712\t成都\t边几\t2','1712\t\t配套脚垫\t8',
    '1718\t北京\t折叠椅\t1','1718\t天津\t木托盘\t2','1718\t\t挂钩\t3'].join('\n');
  const other=['品名\t数量\t订单号\t城市','主机托架\t2\t3086\t西安','理线带\t6\t3086\t',
    '屏幕支架\t3\t3091\t上海','升降桌\t3\t3091\t','脚轮\t6\t3091\t',
    '工作椅\t1\t3110\t合肥','扶手\t1\t3110\t南京','靠垫\t1\t3110\t'].join('\n');
  const labels={'conflict':'同组有不同的值','boundary':'相邻行属于另一组','missing-key':'分组值为空或不可辨认',
    'no-source':'指定方向没有可复制的值','review':'动作未通过核对',
    'exclude':'命中例外，已留空','uncertain':'部分匹配，点此核对'};
  const short=s=>s.length>27?s.slice(0,25)+'…':s;
  let show='示范表',group='订单号',choice=null,expected=null,rendered=-1,receipt=0;
  let buttons=[],waiting=false,sampleLesson=false,entryOffer=null,freshText=false;
  const sampleSheet=()=>show==='示范表'||show==='换列表';
  const mutations=new MutationObserver(()=>{});
  function startCheck(q){
    mutations.disconnect();
    if(!fresh(q))throw Error('画面与表格不符，未写入。');
    mutations.observe(grid,{subtree:true,attributes:true,childList:true,characterData:true});
  }
  const toast=what=>{by('toast').textContent=what||''};
  function error(e){toast(e instanceof Error?e.message:'请重新选择。')}
  function item(tag,value=''){
    const e=document.createElement(tag);e.textContent=value;return e;
  }
  function selectCell(r,j){
    const q=c.inspect(),{sheet,lesson,status}=q,v=sheet.rows[r][j];
    if(lesson||status==='armed'){
      const at=q.holds.find(e=>e.to===r&&e.column===j);
      if(q.canCorrect&&!waiting&&!document.hidden&&fresh(q)){
        if(at?.reason==='uncertain')return attempt(()=>openFeedback(q,r,'allow'));
        if(q.edits.some(e=>e.to===r&&e.column===j))return attempt(()=>openFeedback(q,r,'reject'));
      }
      toast(at?labels[at.reason]:'要改变方向或列，请先点「重新教」。');
      return;
    }
    if(sheet.headers[j]===group){toast('分组列保持原样，请选择另一列。');return}
    if(v!==''){
      if(!v.trim()){toast('这格只有空白字符，请选择有明确内容的格子。');return}
      choice={from:r,column:j};toast('');
    }else if(!choice||choice.column!==j||Math.abs(choice.from-r)!==1){
      toast('先点有值的格子，再点同一列相邻的空格。');return;
    }else{
      const g=sheet.headers.indexOf(group),id=sheet.rows[r][g];
      if(!id.trim()||id!==sheet.rows[choice.from][g]){toast('两行不属于同一组，未复制。');return}
      choice.to=r;toast('');
    }
    highlight();panel();
  }
  function fresh(snapshot){
    const t=snapshot.sheet;
    if(!t||rendered!==snapshot.revision||grid.tHead?.rows[0]?.cells.length!==t.headers.length+1||
        !t.headers.every((h,j)=>grid.tHead.rows[0].cells[j+1].textContent===h))return false;
    return grid.tBodies[0]?.rows.length===t.rows.length&&
      t.rows.every((row,i)=>row.every((value,j)=>{
        const btn=buttons[i]?.[j];
        return btn&&grid.tBodies[0].rows[i].cells[j+1]?.firstChild===btn&&btn.textContent===value;
      }));
  }
  // Only our local cell controls can acknowledge an intended click. Edits
  // go into the immutable draft after both clicks on every pair succeed.
  function touch(r,j,value,rev){
    const btn=buttons[r]?.[j];
    if(document.hidden||mutations.takeRecords().length||!btn||!btn.isConnected||btn.disabled||btn.textContent!==value||rendered!==rev||
       grid.tBodies[0]?.rows[r]?.cells[j+1]?.firstChild!==btn)return false;
    const ticket={btn,ok:false};
    expected=ticket;
    try{btn.click()}finally{expected=null}
    if(ticket.ok)receipt++;
    return !document.hidden&&ticket.ok&&!mutations.takeRecords().length&&btn.textContent===value&&btn.isConnected;
  }
  function draw(snapshot){
    const t=snapshot.sheet;
    buttons=[];rendered=snapshot.revision;
    grid.replaceChildren();by('group').replaceChildren();
    by('sheet-name').textContent=t?show:'未载入表格';
    by('size').textContent=t?t.rows.length+' 行 × '+t.headers.length+' 列':'';
    if(!t)return;
    if(snapshot.lesson&&t.headers.includes(snapshot.lesson.group))group=snapshot.lesson.group;
    if(!t.headers.includes(group))group=t.headers[0];
    const head=grid.createTHead().insertRow();
    head.append(item('th','#'));
    for(const value of t.headers){
      const option=item('option',value);option.value=value;by('group').append(option);
      const cell=item('th',value);cell.title=value;cell.scope='col';head.append(cell);
    }
    by('group').value=group;
    const body=grid.createTBody();
    for(const [r,row] of t.rows.entries()){
      const tr=body.insertRow(),index=item('th',String(r+1).padStart(2,'0'));
      index.scope='row';tr.append(index);
      const cells=[];
      for(const [j,value] of row.entries()){
        const btn=item('button',value);
        btn.type='button';btn.title=value;btn.dataset.r=r;btn.dataset.c=j;
        btn.className=value===''?'empty':'';
        btn.setAttribute('aria-label','第 '+(r+1)+' 行 '+short(t.headers[j])+' '+(value===''?'空格':short(value)));
        btn.addEventListener('click',ev=>{
          if(expected){
            if(expected.btn===btn&&ev.target===btn&&!ev.isTrusted)expected.ok=true;
            return;
          }
          if(ev.isTrusted)selectCell(r,j);
        });
        tr.insertCell().append(btn);cells.push(btn);
      }
      buttons.push(cells);
    }
    for(const e of snapshot.edits){
      const b=buttons[e.to][e.column];b.classList.add('filled');
      b.title='从第 '+(e.origin+1)+' 行复制 · '+b.textContent;
      const note=snapshot.canCorrect?'，点此纠正':'';
      b.title+=note;
      b.setAttribute('aria-label',b.getAttribute('aria-label')+'，已填'+note);
    }
    for(const e of snapshot.holds){
      const b=buttons[e.to][e.column];b.classList.add('held');
      if(['exclude','uncertain'].includes(e.reason))b.classList.add(e.reason);
      b.title=labels[e.reason];b.setAttribute('aria-label',b.getAttribute('aria-label')+'，待核，'+b.title);
    }
    highlight();
    // Keep the target visible when reordering moves it past a phone viewport.
    revealColumn(snapshot);
  }
  function revealColumn(snapshot){
    if(!snapshot.sheet)return;
    const t=snapshot.sheet;
    const col=snapshot.lesson?t.headers.indexOf(snapshot.lesson.column):t.headers.indexOf('城市');
    if(col>=0&&buttons.length){
      const target=buttons[0][col].getBoundingClientRect(),pane=by('viewport').getBoundingClientRect();
      if(target.left<pane.left||target.right>pane.right)
        by('viewport').scrollLeft+=target.right-pane.right+1;
    }
  }
  function highlight(){
    for(const b of grid.querySelectorAll('.source,.cue,.target'))b.classList.remove('source','cue','target','up');
    if(choice){
      buttons[choice.from][choice.column].classList.add('source');
      if(choice.to!==undefined){
        const target=buttons[choice.to][choice.column];
        target.classList.add('cue','target');
        target.classList.toggle('up',choice.to<choice.from);
      }
      else if(show==='示范表'&&choice.from===0&&choice.column===1)buttons[1][1].classList.add('cue','target');
    }else if(show==='示范表'&&!c.inspect().lesson&&group==='订单号'&&buttons[0]?.[1]?.textContent==='杭州'){
      buttons[0][1].classList.add('cue');
    }
  }
  function countdown(q){
    const text=q.offerId?'授权剩余 '+Math.ceil(q.remainingMs/1000)+' 秒':'';
    for(const key of ['remaining','entry-remaining']){
      const node=by(key);
      if(node.textContent!==text)node.textContent=text;
      node.hidden=!text;
    }
  }
  function panel(){
    const q=c.inspect(),t=q.sheet,l=q.lesson,armed=q.status==='armed',offered=q.status==='offered';
    if(!l)sampleLesson=false;
    waiting=armed||offered;
    countdown(q);
    const demoReady=armed&&sampleLesson&&sampleSheet();
    by('demo').disabled=waiting;
    by('next').disabled=waiting&&!demoReady;
    by('next').textContent=demoReady?'用内置样例演示一次':'换一张表';
    by('undo').disabled=!q.canUndo;
    by('forget').disabled=!l&&!choice;by('group').disabled=!!l||!t;
    by('copy').disabled=!t||waiting;by('save').disabled=!t;
    by('teach').hidden=!!l||!t;
    by('teach').disabled=choice?.to===undefined;
    by('apply').hidden=!l||!t||waiting||['schema','ready','nothing','corrected'].includes(q.reason);
    by('review-rules').hidden=waiting||!q.rules.length;
    by('review-rules').textContent='查看已记住的例外　'+q.rules.length;
    by('arm').hidden=!l||waiting;
    by('delegate').hidden=!connected||!l||waiting;
    by('cancel').hidden=!waiting;
    by('written').textContent=q.edits.length;by('held').textContent=q.holds.length;
    const notes=by('notes');notes.replaceChildren();
    for(const e of q.holds){
      const b=item('button','第 '+(e.to+1)+' 行　'+labels[e.reason]);
      b.onclick=ev=>{
        if(!ev.isTrusted||document.hidden)return;
        const btn=buttons[e.to][e.column];btn.scrollIntoView({block:'nearest'});btn.focus();
        if(e.reason==='uncertain'&&rendered===q.revision)selectCell(e.to,e.column);
      };
      notes.append(b);
    }
    let phase='01',mode='示范',title='点一下「杭州」',guide='再点它正下方的空格。订单号相同的行可以沿用同一个城市。';
    if(q.reason==='stale'){toast('画面发生变化，已放弃整批修改。')}
    if(!t){title='先打开一张表';guide='点「示范表」练习，或直接粘贴自己的表格。'}
    else if(offered){
      phase='03';mode='待启用';title='已向代理发出一次授权';
      guide='请留在本页，等代理启用后再粘贴。代理只能启用或取消，并查看本次状态和数量。';
    }else if(armed){
      phase='03';mode='等待新表';title='下一张，自动补一次';
      guide='点「粘贴表格」并粘贴新表。列名要完全相同，顺序可以变。只改本页草稿。'+
        (demoReady?'也可用内置样例演示，这会用掉本次授权。':'');
    }else if(l){
      phase='03';mode=q.reason==='schema'?'已停下':'已记住';
      title=short(l.column)+' · 向'+(l.delta===1?'下':'上')+'补格';
      guide='按「'+short(l.group)+'」分组。只复制到相邻空格，可连续填多格。';
      if(q.reason==='schema'){guide='新表的列名不一致，未填写。可选择原来的表或重新示范。'}
      else if(q.reason==='ready'&&receipt===2*q.edits.length){guide+=' 刚才在本页点了 '+receipt+' 次。'}
      else if(q.reason==='corrected'){mode='已纠正';guide='当前草稿已更新。下张表也会检查这些例外。'}
      else if(q.reason==='taught'){guide+=' 现在可以补齐本表，或授权处理下一张。'}
      else if(q.reason==='stale'){guide='表格或点击回执已变，整批未写入。'}
      else if(q.reason==='nothing'){guide='没有还可以自动填写的空格。'}
      if(q.canCorrect&&q.edits.length)guide+=' 点已填绿格可以纠正。';
      if(q.canCorrect&&q.holds.some(e=>e.reason==='uncertain'))guide+=' 点「可补？」确认例外。';
    }else if(choice){
      phase='02';mode='待确认';
      title=choice.to===undefined?'再点相邻的空格':'第 '+(choice.from+1)+' 行 → 第 '+(choice.to+1)+' 行';
      guide=choice.to===undefined?'选上方或下方。同一列、同一组才可以复制。':
        '确认在「'+short(group)+'」相同的相邻行之间复制「'+short(t.headers[choice.column])+'」。已有值保持不变。';
    }else if(show!=='示范表'||group!=='订单号'){
      title='选择一个有值的格子';guide='先核对分组列，再点一个有内容的格子和它上下相邻的空格。';
    }
    by('step').textContent=title;by('guide').textContent=guide;
    by('mode').textContent=mode;by('phase').textContent=phase;
  }
  function redraw(){choice=null;draw(c.inspect());panel()}
  function load(source,name){
    const old=show,previous=c.inspect().revision;
    const request=c.status(), delegated=request.status==='armed'&&exposed?.offerId===request.offerId;
    exposed=null;
    show=name;receipt=0;choice=null;
    try{
      const res=c.load(source,q=>{draw(q);startCheck(q)},touch);
      mutations.disconnect();
      if(delegated&&['done','held','expired'].includes(res.status))exposed=c.status();
      redraw();by('viewport').scrollTop=0;
      toast(res.status==='expired'?'上次授权已过期，仅载入原表。':'');
    }catch(e){mutations.disconnect();if(delegated)exposed={status:'held',written:0,held:0,offerId:null};if(previous===c.inspect().revision)show=old;redraw();throw e}
  }
  function attempt(fn){try{toast('');fn()}catch(e){error(e);panel()}}
  // Correction state never crosses the owner window or changes the four-field
  // remote receipt. A preview is tied to the current draft and exact choice.
  const feedback=by('feedback'),rulesDialog=by('compiled-rules'),field=by('field');
  let correction=null;
  const describe=x=>'「'+x.field+'」 = 「'+x.value+'」';
  function clearFeedback(){
    correction=null;
    field.replaceChildren();
    for(const id of ['feedback-context','feedback-facts','feedback-help','feedback-impact','feedback-error'])
      by(id).replaceChildren();
    by('feedback-ok').disabled=true;
  }
  function leaveFeedback(){
    clearFeedback();
    feedback.close();
  }
  function preview(){
    if(!correction)return;
    const {to,kind,revision,fields}=correction;
    const impact=by('feedback-impact'),bad=by('feedback-error');
    impact.replaceChildren();bad.hidden=true;
    correction.options=null;by('feedback-ok').disabled=true;
    try{
      const q=c.inspect();
      if(q.revision!==revision||!q.canCorrect||waiting||document.hidden||!fresh(q))throw Error('表格发生变化，请取消后重新选择。');
      const selected=kind==='reject'&&field.value?field.value:null;
      const options={revision,to,kind,field:selected};
      const facts=by('feedback-facts'),help=by('feedback-help');
      if(kind==='reject'){
        const choices=selected===null?fields:fields.filter(x=>x.field===selected);
        if(!choices.length)throw Error('这行没有可作判断的其他字段。可以取消并点「撤销上次」。');
        facts.textContent=choices.map(describe).join('、');
        help.textContent=choices.length>1?'先把它们都当成可能的原因。只符合其中一部分的行也会留空，等你核对。':
          '以后这个字段和值完全相同的行都会留空。';
      }else{
        const matched=q.rules.flat().filter(x=>q.sheet.rows[to][q.sheet.headers.indexOf(x.field)]===x.value);
        facts.textContent='将排除的条件　'+[...new Set(matched.map(describe))].join('、');
        help.textContent='确认这行可以补，其他例外仍然保留。';
      }
      const change=c.previewFeedback(options);
      for(const [list,action,cls] of [[change.removed,'清空','remove'],[change.added,'补上','add']]){
        const rows=list.slice().sort((a,b)=>a-b).map(i=>i+1);
        const line=item('p',action+' '+rows.length+' 格'+(rows.length?'　第 '+rows.join('、')+' 行':''));
        line.className=cls;impact.append(line);
      }
      correction.options=options;
      by('feedback-ok').disabled=false;
    }catch(e){
      bad.textContent=e instanceof Error?e.message:'无法预览，请重新选择。';bad.hidden=false;
    }
  }
  function openFeedback(q,to,kind){
    if(feedback.open||entry.open||rulesDialog.open||!q.lesson||!q.canCorrect||waiting||document.hidden||!fresh(q))return;
    clearFeedback();
    const reject=kind==='reject';
    const fields=reject?RowExceptions.choices(q.sheet,to,q.lesson.group,q.lesson.column):[];
    correction={revision:q.revision,to,kind,fields};
    by('feedback-title').textContent=reject?'这行不该补？':'这行可以补？';
    by('feedback-context').textContent='第 '+(to+1)+' 行　'+short(q.lesson.column)+(reject?'　'+short(q.sheet.rows[to][q.sheet.headers.indexOf(q.lesson.column)]):'');
    by('feedback-field').hidden=!reject;
    by('feedback-ok').textContent=reject?'确认留空':'确认可以补';
    if(reject){
      const any=item('option','先保留全部可能');any.value='';field.append(any);
      for(const choice of fields){
        const option=item('option',short(choice.field)+' = '+short(choice.value));
        option.value=choice.field;field.append(option);
      }
    }
    preview();feedback.showModal();feedback.scrollTop=0;
    by('feedback-back').focus({preventScroll:true});
  }
  // This only updates a local preview. A separate trusted click is required
  // to commit the exact choice shown here, even on keyboard selection.
  field.onchange=()=>{if(feedback.open)preview()};
  by('feedback-back').onclick=leaveFeedback;
  feedback.oncancel=ev=>{ev.preventDefault();leaveFeedback()};
  by('feedback-ok').onclick=ev=>{
    if(!ev.isTrusted||!feedback.open||document.hidden||waiting||ev.currentTarget.disabled||!correction?.options)return;
    const options=correction.options,q=c.inspect();
    if(!fresh(q)||!q.canCorrect||q.revision!==options.revision||(options.kind==='reject'&&(field.value||null)!==options.field)){
      leaveFeedback();toast('表格或条件发生变化，未提交纠正。');return;
    }
    leaveFeedback();exposed=null;
    attempt(()=>{
      startCheck(c.inspect());receipt=0;
      try{c.feedback({...options,approve:true},touch)}
      finally{mutations.disconnect();redraw()}
    });
  };
  by('review-rules').onclick=ev=>{
    if(!ev.isTrusted||document.hidden||waiting||ev.currentTarget.hidden||rulesDialog.open||feedback.open||entry.open)return;
    const list=by('rule-list');list.replaceChildren();
    for(const rule of c.inspect().rules)list.append(item('li',rule.map(describe).join('、')));
    if(list.childElementCount)rulesDialog.showModal();
  };
  function leaveRules(){by('rule-list').replaceChildren();rulesDialog.close()}
  by('rules-close').onclick=leaveRules;
  rulesDialog.oncancel=ev=>{ev.preventDefault();leaveRules()};
  const ownerAction=fn=>ev=>{
    if(!ev.isTrusted||document.hidden||ev.currentTarget.disabled||ev.currentTarget.hidden)return;
    exposed=null;
    attempt(fn);
  };
  by('group').onchange=()=>{group=by('group').value;choice=null;toast('');highlight();panel()};
  by('teach').onclick=ownerAction(()=>{
    const q=c.inspect();if(!fresh(q))throw Error('页面与表格不符。');
    c.teach({from:choice.from,to:choice.to,column:q.sheet.headers[choice.column],group,approve:true});
    sampleLesson=sampleSheet();
    redraw();
  });
  by('apply').onclick=ownerAction(()=>{
    startCheck(c.inspect());receipt=0;
    try{c.apply(touch)}finally{mutations.disconnect();redraw()}
  });
  by('demo').onclick=ev=>{
    if(ev.isTrusted&&!waiting&&!document.hidden)attempt(()=>load(sample,'示范表'));
  };
  by('next').onclick=ev=>{
    if(!ev.isTrusted||document.hidden||by('next').disabled)return;
    if(waiting&&!(c.status().status==='armed'&&sampleLesson&&sampleSheet()))return;
    attempt(()=>load(other,'换列表'));
  };
  by('arm').onclick=ev=>{
    if(ev.isTrusted&&!document.hidden&&!waiting)attempt(()=>{exposed=null;c.arm(c.offer().offerId);panel()});
  };
  if(connected){
    const idle=()=>({status:'idle',offerId:null,written:0,held:0});
    by('delegate').onclick=ev=>{
      if(!ev.isTrusted||document.hidden||waiting)return;
      attempt(()=>{exposed=c.offer();panel()});
    };
    const status=()=>{
      if(!exposed)return idle();
      const now=c.status();
      if(exposed.offerId&&now.offerId!==exposed.offerId)
        exposed=['expired','canceled'].includes(now.status)?now:idle();
      return exposed;
    };
    const change=(method,ref)=>{
      if(!ref||status().offerId!==ref||c.status().offerId!==ref||document.hidden)
        throw Error('Offer unavailable');
      if(method==='arm'&&c.status().status!=='offered')throw Error('Not pending');
      exposed=c.remote[method](ref);panel();
      if(method==='cancel')toast('代理已取消本次授权。下一张表只会载入原文。');
      if(entry.open)prepareInput(c.inspect(),method==='cancel'?'代理已取消，载入后仅展示原文。':'');
      return status();
    };
    globalThis.reflexSheetHandle=Object.freeze({status,arm:ref=>change('arm',ref),cancel:ref=>change('cancel',ref)});
  }
  function cancel(){
    const id=c.status().offerId;
    if(id){const x=c.cancel(id);if(exposed?.offerId===id)exposed=x;}
    choice=null;highlight();panel();toast(id?'已取消本次授权。':'');
    if(entry.open&&!by('load').hidden)prepareInput(c.inspect(),'授权已取消，载入后仅展示原文。');
  }
  by('cancel').onclick=cancel;
  by('undo').onclick=ownerAction(()=>{c.undo();redraw()});
  by('forget').onclick=ownerAction(()=>{c.forget();redraw()});
  by('reset').onclick=ownerAction(()=>{c.clear();by('raw').value='';group='订单号';redraw()});
  function prepareInput(q,message=''){
    const pending=q.status==='offered',armed=q.status==='armed';
    entryOffer=armed?q.offerId:null;
    freshText=false;
    // Never carry input across the transition from offered to armed.
    if(pending||armed)by('raw').value='';
    by('raw').readOnly=pending;
    by('load').disabled=pending||armed;
    by('load').textContent=armed?'载入并补格':'载入表格';
    by('import-help').textContent=message||(pending?'等待代理启用。请稍后粘贴，点「返回」可取消授权。':
      '请粘贴含表头的区域，支持 2 至 32 列、最多 500 行的纯文本。新表会替换原草稿。'+
      (armed?'已启用，粘贴即补格。手动输入后请点「载入并补格」。':''));
    countdown(q);
  }
  function openDialog(output=false){
    by('import-title').textContent=output?'手动复制草稿':'从表格粘贴';
    by('warning').textContent='';
    by('raw').readOnly=output;by('load').hidden=output;
    by('raw').value=output?c.output():'';
    if(output)by('import-help').textContent='选中文本后用系统复制命令。目标软件可能自行转换数字和日期。';
    else prepareInput(c.inspect());
    entry.showModal();by('raw').focus();if(output)by('raw').select();
  }
  by('import').onclick=()=>openDialog();
  function receive(raw){
    const prev=c.inspect().revision;
    entryOffer=null;freshText=false;
    try{load(raw,'我的表格');by('raw').value='';entry.close()}
    catch(e){
      const msg=prev===c.inspect().revision?' 先前的草稿已保留。':' 新表已载入，未补格。';
      by('warning').textContent=e.message+msg+' 自动补格授权已取消。';
      prepareInput(c.inspect(),'请修改输入后点「载入表格」。本次只载入，不自动补格。');
    }
  }
  by('raw').oninput=e=>{
    if(!entryOffer)return;
    const q=c.status();
    freshText=e.isTrusted&&q.status==='armed'&&entryOffer===q.offerId&&by('raw').value!=='';
    by('load').disabled=!freshText;
  };
  by('load').onclick=e=>{
    if(!e.isTrusted||document.hidden||!entry.open||by('raw').readOnly)return;
    const q=c.status();
    if(q.status==='offered'||(q.status==='armed'&&(!freshText||entryOffer!==q.offerId)))return;
    receive(by('raw').value);
  };
  by('raw').onpaste=e=>{
    if(!e.isTrusted||!entry.open||document.hidden||by('raw').readOnly)return;
    const q=c.status();
    if(by('raw').value===''&&e.clipboardData&&q.status==='armed'&&entryOffer===q.offerId){
      e.preventDefault();
      const raw=e.clipboardData.getData('text/plain');
      by('raw').value=raw;
      receive(raw);
    }
  };
  function closeEntry(){
    by('raw').value='';entryOffer=null;freshText=false;
    if(c.status().offerId)cancel();
    entry.close();
  }
  by('back').onclick=closeEntry;
  entry.oncancel=ev=>{ev.preventDefault();closeEntry()};
  by('copy').onclick=async ev=>{
    if(!ev.isTrusted||waiting||document.hidden)return;
    const version=c.inspect().revision;
    const current=()=>version===c.inspect().revision&&!waiting&&!entry.open&&!feedback.open&&!rulesDialog.open&&!document.hidden;
    try{await navigator.clipboard.writeText(c.output());if(current())toast('草稿已复制，请粘贴到新工作表核对。')}
    catch{if(current())openDialog(true)}
  };
  by('save').onclick=()=>attempt(()=>{
    const url=URL.createObjectURL(new Blob(['\ufeff',c.output()],{type:'text/tab-separated-values;charset=utf-8'}));
    const a=item('a');a.download='ReflexLoop-draft.tsv';a.href=url;a.click();
    setTimeout(()=>URL.revokeObjectURL(url),5000);
  });
  window.addEventListener('keydown',e=>{if(e.key==='Escape'&&!entry.open&&!feedback.open&&!rulesDialog.open)cancel()});
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden&&feedback.open)leaveFeedback();
    if(document.hidden&&rulesDialog.open)leaveRules();
    if(document.hidden&&waiting){
      cancel();
      if(entry.open)by('import-help').textContent='页面离开前台，自动执行已取消。点「载入表格」仅载入原文。';
    }
  });
  window.addEventListener('pagehide',()=>{if(waiting)cancel()});
  setInterval(()=>{
    if(!waiting)return;
    const q=c.inspect();
    if(q.offerId){countdown(q);return}
    if(entry.open)prepareInput(q,'授权已过期，载入后仅展示原文。');
    panel();toast('授权已过期，下一张表需要重新确认。');
  },250);
  new ResizeObserver(()=>revealColumn(c.inspect())).observe(by('viewport'));
  load(sample,'示范表');
})();
