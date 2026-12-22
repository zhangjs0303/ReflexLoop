// Serialized by Playwright. The JSHandle belongs to the original document.
// No remote string is compiled. Only visible columns go to the planner.
function install({tableId,labelColumn,checkColumn,visual,discover,radioGroup}){
  const radio=radioGroup!==undefined,kind=radio?'radio':'checkbox';
  let active,bundle;
  const check=(ok,reason='draft-unavailable')=>{if(!ok)throw Error(reason);};
  function visible(el,link=false){
    check(el.isConnected&&el.getClientRects().length===1&&
      (link?el instanceof HTMLAnchorElement&&!el.parentElement.closest('a'):!el.closest('a'))&&
      !el.closest('form,dialog,[popover],[hidden],[inert],:disabled,[contenteditable],button,'+
        '[aria-hidden=true i],[aria-disabled=true i],[aria-readonly=true i]'));
    for(let n=el;n;n=n.parentElement){
      const s=getComputedStyle(n);
      check(!n.shadowRoot&&s.visibility==='visible'&&s.opacity==='1'&&s.pointerEvents!=='none'&&
        s.clipPath==='none'&&s.filter==='none'&&s.transform==='none'&&s.maskImage==='none');
    }
    const {x,y,width,height}=el.getBoundingClientRect();
    check(width>=4&&height>=4&&x>=0&&y>=0&&x+width<=innerWidth&&y+height<=innerHeight);
    for(const f of [.2,.5,.8]){
      const hit=document.elementFromPoint(x+width*f,y+height/2);
      check(hit&&(hit===el||el.contains(hit)));
    }
    return [x,y,width,height];
  }
  function text(el){
    const style=getComputedStyle(el);
    check(parseFloat(style.fontSize)>=8&&style.textTransform==='none'&&
      !el.childElementCount&&el.textContent===el.innerText&&el.innerText.trim()===el.innerText&&
      el.innerText&&el.innerText.length<=256&&el.scrollWidth<=el.clientWidth+1&&el.scrollHeight<=el.clientHeight+1&&
      !el.matches('[aria-label],[aria-labelledby]')&&
      ['::before','::after'].every(p=>['none','normal'].includes(getComputedStyle(el,p).content)));
    return el.innerText;
  }
  // A table can be transparent. Reject overlapping neighbours even
  // when they ignore pointer events, and image paint behind the crop.
  // This check supplements owner authorization of the entire preview.
  function checkCrop(table,rect){
    const outside=b=>!b.width||!b.height||b.right<=rect.left||b.bottom<=rect.top||
      b.left>=rect.right||b.top>=rect.bottom;
    function paint(el){
      const s=getComputedStyle(el);
      check(s.backgroundImage==='none'&&s.boxShadow==='none'&&s.backdropFilter==='none'&&
        ['::before','::after'].every(p=>['none','normal'].includes(getComputedStyle(el,p).content)),
        'draft-image-overlap');
    }
    let budget=4096;
    function independent(root,skip){
      for(const n of root.childNodes){
        if(n===skip)continue;
        check(--budget>=0,'draft-image-overlap');
        if(n.nodeType===Node.TEXT_NODE&&n.textContent.trim()){
          const r=document.createRange();r.selectNodeContents(n);
          check(Array.from(r.getClientRects()).every(outside),'draft-image-overlap');
        }else if(n.nodeType===Node.ELEMENT_NODE){
          check(Array.from(n.getClientRects()).every(outside)&&!n.shadowRoot,'draft-image-overlap');
          independent(n);
        }
      }
    }
    for(let el=table;el;el=el.parentElement){
      paint(el);
      if(el.parentElement)independent(el.parentElement,el);
    }
    for(const el of table.querySelectorAll('*'))paint(el);
  }
  // The owner provides the exact caption. Never prefer the first,
  // largest or most similar table, even if a duplicate is hidden.
  function locate(instruction){
    if(!discover){
      const nodes=document.querySelectorAll('#'+CSS.escape(tableId));
      check(nodes.length===1);
      return nodes[0];
    }
    const matches=Array.from(document.querySelectorAll('table > caption')).filter(c=>
      c.textContent.trim()===instruction||c.innerText.trim()===instruction);
    check(matches.length===1,'draft-table-ambiguous');
    const table=matches[0].parentElement;
    check(table.querySelectorAll(':scope > caption').length===1&&
      table.querySelectorAll(':scope > thead').length===1&&
      !table.matches('[aria-label],[aria-labelledby],[role]'),'draft-table-ambiguous');
    return table;
  }
  function infer(body,headers){
    const rows=Array.from(body.rows),explicit=new Set(),picks=new Set();
    const code='draft-columns-ambiguous';
    let named=0;
    for(const row of rows){
      check(row.cells.length===headers.length,code);
      const cells=Array.from(row.cells);
      let marked=false;
      const controls=row.querySelectorAll('input,button,textarea,select,[role=checkbox],[role=switch],[role=radio]');
      const box=controls[0];
      check(controls.length===1&&box instanceof HTMLInputElement&&box.type===kind,code);
      const pick=cells.indexOf(box.parentElement);
      check(pick>=0,code);picks.add(pick);
      for(const [i,c] of cells.entries()){
        if(c.tagName==='TH'){
          check(c.scope==='row'&&i!==pick,code);
          explicit.add(i);marked=true;
        }
      }
      const ref=box.getAttribute('aria-labelledby'),label=box.getAttribute('aria-label');
      if(ref!==null||label!==null){
        check(ref===null||label===null,code);
        const matches=cells.filter((c,i)=>i!==pick&&(ref!==null?ref&&c.id===ref:c.textContent===label));
        check(matches.length===1,code);explicit.add(cells.indexOf(matches[0]));marked=true;
      }
      if(marked)named++;
    }
    check(picks.size===1&&explicit.size<=1,code);
    const [pick]=picks;
    let [label]=explicit;
    if(named!==rows.length){
      // Numbers, ISO dates and flags are possible data. A numeric name
      // requires positive semantic evidence, never an ordinal guess.
      const names=headers.map((_,i)=>i).filter(i=>i!==pick&&rows.every(row=>{
        const v=row.cells[i].textContent.normalize('NFKC');
        return /\p{L}/u.test(v)&&!/^(?:true|false)$/i.test(v);
      }));
      check(names.length===1&&(label===undefined||names[0]===label),code);
      [label]=names;
    }
    check(label!==pick,code);
    return {label,pick};
  }
  function snapshot(instruction){
    check(window.top===window&&!frames.length&&document.hasFocus()&&document.visibilityState==='visible'&&
      document.fonts.status==='loaded'&&!document.getAnimations().length&&!document.pointerLockElement&&
      !document.querySelector('dialog[open],[aria-modal=true i],:popover-open'));
    const table=locate(instruction);
    check(table instanceof HTMLTableElement&&table.caption&&table.tHead?.rows.length===1&&
      table.tBodies.length===1&&!table.tFoot&&table.rows.length>=3&&table.rows.length<=17);
    const rects=[visible(table.caption)];
    check(text(table.caption)===instruction,'draft-instruction-changed');
    const head=table.tHead.rows[0];
    check(head.cells.length>=3&&head.cells.length<=10);
    const headers=Array.from(head.cells,c=>{
      check(c.tagName==='TH'&&c.colSpan===1&&c.rowSpan===1);rects.push(visible(c));return text(c);
    });
    const body=table.tBodies[0];
    check(body.rows.length===table.rows.length-1);
    const {label,pick}=discover?infer(body,headers):
      {label:headers.indexOf(labelColumn),pick:headers.indexOf(checkColumn)};
    check(label!==-1&&pick!==-1&&new Set(headers.map(s=>s.normalize('NFKC').toLowerCase())).size===headers.length);
    const mapping={labelColumn:headers[label],checkColumn:headers[pick]};
    const controls=[],rows=[],states=[];
    for(const row of body.rows){
      check(row.cells.length===headers.length);
      const data=Array.from(row.cells,(c,i)=>{
        check(c.colSpan===1&&c.rowSpan===1);rects.push(visible(c));
        if(i!==pick)return text(c);
        const box=c.firstElementChild;
        check(c.childElementCount===1&&!c.textContent.trim()&&box instanceof HTMLInputElement&&
          box.type===kind&&!box.form&&!box.disabled&&!box.readOnly&&!box.indeterminate&&
          !box.matches('[role],[aria-checked],[popovertarget],[form]')&&
          !box.labels.length);
        if(radio)check(box.name===radioGroup&&box.getRootNode()===document&&
          !box.matches('[aria-selected],[aria-owns]')&&['auto','radio'].includes(getComputedStyle(box).appearance),
          'draft-radio-group');
        rects.push(visible(box));controls.push(box);states.push(box.checked);
        return null;
      });
      const box=controls.at(-1),nameCell=row.cells[label];
      const ref=box.getAttribute('aria-labelledby'),name=box.getAttribute('aria-label');
      if(name!==null)check(ref===null&&name===data[label]);
      if(ref!==null)check(ref&&ref===nameCell.id&&!/\s/u.test(ref)&&
        document.querySelectorAll('#'+CSS.escape(ref)).length===1);
      rows.push({text:data[label],values:Object.fromEntries(headers.flatMap((key,i)=>
        i===label||i===pick?[]:[[key,data[i]]]))});
    }
    const peers=[];
    if(radio){
      // Reject any same-group member outside the table, even if hidden.
      // Keep unrelated checked states in this renderer only.
      const inputs=document.querySelectorAll('input');
      check(inputs.length<=4096&&states.filter(Boolean).length===1,'draft-radio-group');
      for(const el of inputs){
        if(controls.includes(el))continue;
        if(el.type==='radio')check(el.form!==null||el.name!==radioGroup,'draft-radio-group');
        if(el.type==='radio'||el.type==='checkbox')peers.push([el,el.checked,el.indeterminate]);
      }
      mapping.radioGroup=radioGroup;
    }
    let area;
    if(visual){
      const r=table.getBoundingClientRect();
      checkCrop(table,r);
      const x=Math.ceil(r.left),y=Math.ceil(r.top),w=Math.floor(r.right)-x,h=Math.floor(r.bottom)-y;
      check(x>=0&&y>=0&&w>0&&h>0&&x+w<=innerWidth&&y+h<=innerHeight&&w*h<=4194304&&
        visualViewport.scale===1&&visualViewport.offsetLeft===0&&visualViewport.offsetTop===0);
      const boxes=controls.map(el=>{
        const b=el.getBoundingClientRect();
        check(b.left>=x&&b.top>=y&&b.right<=x+w&&b.bottom<=y+h);
        return [b.x-x,b.y-y,b.width,b.height];
      });
      area={x,y,w,h,vw:innerWidth,vh:innerHeight,boxes};
    }
    return {table,controls,states,rows,area,mapping,peers,shape:JSON.stringify([instruction,location.href,headers,mapping,rows,rects,area])};
  }
  const events=['input','change','click','pointerdown','keydown','focusin','blur','scroll','pagehide','resize'];
  // Keep all tables and their original controls pinned for a single
  // multi-step draft, including the gaps between two planner requests.
  function receiptState(receipts){
    const code='draft-receipt-mismatch';
    const seen=new Set();
    for(const [selector,value] of receipts){
      const nodes=document.querySelectorAll(selector);
      check(nodes.length===(value===null?0:1),code);
      if(value===null)continue;
      const el=nodes[0];
      check(!seen.has(el)&&!el.closest('table,a,button,form')&&text(el)===value,code);
      visible(el);
      seen.add(el);
    }
  }
  function checkPage(receipts){
    check(window.top===window&&!frames.length&&document.hasFocus()&&document.visibilityState==='visible'&&
      document.fonts.status==='loaded'&&!document.getAnimations().length&&!document.pointerLockElement&&
      !document.querySelector('dialog[open],[aria-modal=true i],:popover-open'),'draft-workflow-changed');
    receiptState(receipts);
  }
  function uniqueLink(label,to){
    const code='draft-link-mismatch';
    const all=Array.from(document.querySelectorAll('a[href]'));
    const byText=value=>all.filter(a=>a.textContent.trim()===value||a.innerText.trim()===value);
    const byURL=value=>all.filter(a=>a.href===value);
    const matches=label===null?byURL(to):byText(label);
    check(matches.length===1,code);
    const a=matches[0];
    check(a instanceof HTMLAnchorElement,code);
    const name=text(a);
    check((to===null||a.href===to)&&(label===null||name===label)&&
      byURL(a.href).length===1&&byText(name).length===1&&
      new URL(a.href).origin===location.origin&&a.href!==location.href&&
      !document.querySelector('base')&&!a.matches('[target],[download],[ping],[onclick],[role],[attributionsrc]')&&
      !a.parentElement.closest('a,button,form,dialog,[contenteditable]'),code);
    visible(a,true);
    return a;
  }
  // The host names the permitted tasks. Only propose unambiguous, plain
  // same-record links. Never infer navigation permission from these labels.
  function discoverBindings({root,names,selected},overview){
    const code='draft-discovery-ambiguous';
    check(Array.isArray(names)&&names.length>=2&&names.length<=8&&
      Array.isArray(selected)&&selected.length===names.length,code);
    let segments=null,review=null;
    if(overview){
      check(location.href===root,'draft-record-mismatch');
      segments=names.map(name=>{
        const a=uniqueLink(name,null);
        const slug=a.href.slice(root.length+1);
        check(a.href===root+'/'+slug&&/^[a-zA-Z0-9_-]{1,64}$/.test(slug),'draft-link-mismatch');
        return slug;
      });
    }else{
      review=text(uniqueLink(null,root));
      check(!names.includes(review),code);
    }
    const nodes=Array.from(document.querySelectorAll('output,[role="status"]'));
    check(nodes.length===selected.filter(v=>v!==null).length,'draft-receipt-mismatch');
    const fields=nodes.map(el=>{
      const tag=el.tagName==='OUTPUT'?'output':'[role="status"]';
      const name=el.getAttribute('name');
      const key=name||el.id;
      check(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(key),code);
      const selector=tag+(name?'[name="'+key+'"]':'#'+key);
      check(document.querySelectorAll(selector).length===1&&
        (!el.id||document.querySelectorAll('#'+CSS.escape(el.id)).length===1),code);
      return {selector,value:text(el)};
    });
    check(new Set(fields.map(f=>f.value)).size===fields.length,code);
    const keys=selected.map(value=>{
      if(value===null)return null;
      const candidates=fields.filter(f=>f.value===value);
      check(candidates.length!==0,'draft-receipt-mismatch');
      check(candidates.length===1&&selected.filter(x=>x===value).length===1,code);
      return candidates[0].selector;
    });
    return {segments,review,keys};
  }
  // Opt-in visual navigation. A local hit test can name a candidate only.
  // Only follow() activates the link, after independent host authorization.
  function navView(cmd){
    const code='draft-navigation-unsafe';
    check(visual&&bundle?.receipts,code);
    const nodes=document.querySelectorAll('nav');
    check(nodes.length===1&&!scrollX&&!scrollY&&visualViewport.scale===1&&
      !visualViewport.offsetLeft&&!visualViewport.offsetTop,code);
    const nav=nodes[0],links=Array.from(nav.children);
    check(links.length===cmd.links.length&&Array.from(nav.childNodes).every(n=>
      n instanceof HTMLAnchorElement||n.nodeType===Node.TEXT_NODE&&!n.textContent.trim()),code);
    visible(nav);
    const r=nav.getBoundingClientRect();
    checkCrop(nav,r);
    const x=Math.ceil(r.left),y=Math.ceil(r.top),width=Math.floor(r.right)-x,height=Math.floor(r.bottom)-y;
    check(width>0&&height>0&&width*height<=4194304,code);
    const boxes=links.map(a=>{
      const label=text(a);
      check(cmd.links.some(([name,url])=>name===label&&url===a.href)&&
        a===uniqueLink(label,a.href),code);
      const b=a.getBoundingClientRect();
      check(b.left>=x&&b.top>=y&&b.right<=x+width&&b.bottom<=y+height,code);
      return [label,b.left-x,b.top-y,b.right-x,b.bottom-y];
    });
    const clip={x,y,width,height};
    const shape=JSON.stringify([clip,boxes,innerWidth,innerHeight]);
    if(bundle.menu===undefined){
      bundle.menu=shape;
      bundle.links=cmd.links;
    }
    check(bundle.menu===shape,'draft-workflow-changed');
    if(!cmd.point)return {ok:true,clip};
    const [px,py]=cmd.point;
    const hits=boxes.filter(([,l,t,r,b])=>px>=l+1&&px<r-1&&py>=t+1&&py<b-1);
    check(Number.isSafeInteger(px)&&Number.isSafeInteger(py)&&hits.length===1&&
      document.elementFromPoint(x+px,y+py)===links[boxes.indexOf(hits[0])],'draft-agent-answer');
    return {ok:true,label:hits[0][0]};
  }
  function follow(cmd){
    check(bundle?.receipts&&!active,'draft-link-mismatch');
    checkBundle();
    const a=uniqueLink(cmd.label,cmd.to);
    check(performance.now()-bundle.at<cmd.limit,'dispatch-expired');
    HTMLElement.prototype.click.call(a);
    return {ok:true};
  }
  function checkBundle(current){
    if(!bundle)return;
    const b=bundle;
    check(!b.dirty&&!b.observer.takeRecords().length,'draft-workflow-changed');
    if(b.receipts)checkPage(b.receipts);
    if(b.links)navView({links:b.links});
    for(const [title,original] of b.tables){
      const now=snapshot(title);
      const states=current?.instruction===title?current.expected:original.states;
      check(now.table===original.table&&now.shape===original.shape&&
        now.controls.every((el,i)=>el===original.controls[i]&&now.states[i]===states[i]),
        'draft-workflow-changed');
    }
    check(b.others.every(([el,on,mixed])=>el.checked===on&&el.indeterminate===mixed),
      'draft-workflow-changed');
  }
  function closeBundle(){
    if(!bundle)return;
    bundle.observer.disconnect();
    navigation.removeEventListener('currententrychange',bundle.move);
    for(const name of events)window.removeEventListener(name,bundle.gap,true);
    bundle=null;
  }
  function openBundle({titles,expectedHref,receipts,inferPages}){
    let bindings;
    const at=performance.now();
    if(inferPages)receipts=[];
    check(!active&&!bundle&&discover&&!radio&&Array.isArray(titles)&&
      (receipts?Array.isArray(receipts)&&titles.length<=1:titles.length>=2)&&
      titles.length<=8&&new Set(titles).size===titles.length);
    check(location.href===expectedHref,'draft-record-mismatch');
    check(window.navigation&&'oncurrententrychange' in window.navigation,'draft-record-unavailable');
    if(receipts){
      const nav=performance.getEntriesByType('navigation')[0];
      check(nav&&nav.name===expectedHref&&!nav.redirectCount,'draft-record-mismatch');
      checkPage(receipts);
      if(inferPages){
        bindings=discoverBindings(inferPages,titles.length===0);
        receipts=bindings.keys.flatMap((key,i)=>key===null?[]:[[key,inferPages.selected[i]]]);
        receiptState(receipts);
      }
    }
    const tables=new Map(titles.map(title=>[title,snapshot(title)]));
    if(receipts&&titles.length)check(!tables.get(titles[0]).states.some(Boolean),'draft-not-empty');
    const used=new Set(Array.from(tables.values()).flatMap(item=>item.controls));
    const inputs=document.querySelectorAll('input');
    check(inputs.length<=4096);
    const others=Array.from(inputs).filter(el=>!used.has(el)&&['radio','checkbox'].includes(el.type))
      .map(el=>[el,el.checked,el.indeterminate]);
    const b=bundle={at,tables,others,receipts,done:new Set(),dirty:false};
    b.move=()=>{b.dirty=true;};
    b.gap=()=>{if(!active)b.dirty=true;};
    b.observer=new MutationObserver(b.move);
    b.observer.observe(document,{childList:true,attributes:true,characterData:true,subtree:true});
    navigation.addEventListener('currententrychange',b.move);
    for(const name of events)window.addEventListener(name,b.gap,true);
    // No row labels, URLs or selected values in the order evidence.
    return {ok:true,...(bindings?{bindings}:{}),values:Array.from(tables.values(),item=>item.rows.map(row=>row.values)),
      columns:Array.from(tables.values(),item=>[item.mapping.labelColumn,item.mapping.checkColumn,
        ...Object.keys(item.rows[0].values).sort()])};
  }
  function stop(){
    if(!active)return;
    active.observer.disconnect();
    if(active.navigation)active.navigation.removeEventListener('currententrychange',active.move);
    for(const name of events)window.removeEventListener(name,active.listen,true);
    active=null;
  }
  function fresh(x){
    checkBundle(x);
    const b=snapshot(x.instruction);
    check(!x.dirty&&!x.observer.takeRecords().length&&b.table===x.before.table&&b.shape===x.before.shape&&
      b.peers.length===x.before.peers.length&&b.peers.every((p,i)=>p.every((v,j)=>v===x.before.peers[i][j]))&&
      b.controls.every((el,i)=>el===x.before.controls[i]&&b.states[i]===x.expected[i]),'draft-changed');
  }
  // Observe only the opted-in interval. Never cancel an owner event,
  // synthesize a click, keep coordinates or record keystrokes.
  function observe(x,e){
    if(x.dirty||!e.isTrusted||x.done){x.dirty=true;return;}
    const i=x.before.controls.indexOf(e.target);
    if(e.type==='pointerdown'){
      check(!x.target&&i>=0&&e.button===0&&e.isPrimary&&e.pointerType==='mouse'&&
        x.expected[i]!==x.want,'draft-agent-action');
      fresh(x);
      x.index=i;x.target=e.target;
      return;
    }
    if(e.type==='blur'&&x.target&&!x.seen.length&&e.target===x.previous&&e.target!==window)return;
    check(e.target===x.target&&i>=0,'draft-agent-action');
    if(e.type==='focusin'&&!x.seen.length)return;
    check(e.type===['click','input','change'][x.seen.length]&&
      (e.type!=='click'||e.button===0&&e.detail===1)&&e.target.checked===x.want,'draft-agent-action');
    if(radio)x.expected.fill(false);
    x.expected[i]=x.want;
    x.seen.push(e.type);
  }
  return (cmd)=>{
    let clicked=false;
    try{
      if(cmd.op==='stop'){stop();return {ok:true};}
      if(cmd.op==='bundle')return openBundle(cmd);
      if(cmd.op==='bundleMenu'){check(!active);checkBundle();return navView(cmd);}
      if(cmd.op==='bundleFollow')return follow(cmd);
      if(cmd.op==='bundleClose'){stop();closeBundle();return {ok:true};}
      if(cmd.op==='bundleCheck'){
        check(bundle&&!active);
        checkBundle();
        if(bundle.receipts&&bundle.done.size===1){
          const item=bundle.tables.get([...bundle.done][0]);
          check(item.states.filter(Boolean).length===1,'draft-effect');
          return {ok:true,done:[...bundle.done],selected:item.rows[item.states.indexOf(true)].text};
        }
        return {ok:true,done:[...bundle.done]};
      }
      if(cmd.op==='inspect'){
        check(!active);
        const {rows,mapping}=snapshot(cmd.instruction);
        return {ok:true,rows,mapping};
      }
      if(cmd.op==='begin'){
        check(!active);
        if(cmd.expectedHref!==undefined){
          check(location.href===cmd.expectedHref,'draft-record-mismatch');
          check(window.navigation&&'oncurrententrychange' in window.navigation,'draft-record-unavailable');
        }
        if(bundle){
          check(bundle.tables.has(cmd.instruction)&&!bundle.done.has(cmd.instruction));
          checkBundle();
        }
        const at=performance.now(),before=snapshot(cmd.instruction);
        const x=active={at,before,instruction:cmd.instruction,dirty:false,expected:before.states.slice(),seen:[]};
        x.observer=new MutationObserver(()=>{x.dirty=true;});
        x.observer.observe(document,{childList:true,attributes:true,characterData:true,subtree:true});
        // A client-side route can change and return to the original href
        // without a DOM mutation. Never carry a grant through that interval.
        if(cmd.expectedHref!==undefined){
          x.navigation=window.navigation;
          x.move=()=>{x.dirty=true;};
          x.navigation.addEventListener('currententrychange',x.move);
        }
        x.listen=e=>{
          if(x.observing){
            try{observe(x,e);}catch{x.dirty=true;}
            return;
          }
          if(x.target&&e.target===x.target&&e.type===['click','input','change'][x.seen.length])x.seen.push(e.type);
          else x.dirty=true;
        };
        for(const name of events)window.addEventListener(name,x.listen,true);
        return {ok:true,rows:before.rows,area:before.area,mapping:before.mapping,href:location.href,
          ...(radio?{previousSelection:before.rows[before.states.indexOf(true)].text}:{})};
      }
      const x=active;
      check(x);
      if(radio&&(cmd.op==='arm'||cmd.op==='activate'))check(cmd.on===true,'draft-radio-group');
      if(cmd.op==='arm'){
        check(!x.done&&!x.observing&&!visual&&typeof cmd.on==='boolean');
        fresh(x);
        check(performance.now()-x.at<cmd.limit,'dispatch-expired');
        x.want=cmd.on;x.previous=document.activeElement;x.observing=true;
        return {ok:true};
      }
      if(cmd.op==='observed'){
        check(x.observing&&!x.done&&!x.dirty&&x.seen.length===3,'draft-agent-action');
        x.done=true;
        fresh(x);
        return {ok:true,text:x.before.rows[x.index].text};
      }
      if(cmd.op==='checkpoint'){check(visual&&!x.done);fresh(x);return {ok:true};}
      if(cmd.op==='confirm'){
        check(x.done);fresh(x);
        if(bundle){
          bundle.tables.get(x.instruction).states=x.expected.slice();
          bundle.done.add(x.instruction);
        }
        stop();return {ok:true};
      }
      check(cmd.op==='activate'&&!x.observing&&!x.done&&typeof cmd.on==='boolean');
      x.done=true;
      const i=x.before.rows.findIndex(r=>r.text===cmd.text);
      check(i>=0&&x.before.rows.filter(r=>r.text===cmd.text).length===1);
      fresh(x);
      check(performance.now()-x.at<cmd.limit,'dispatch-expired');
      if(x.expected[i]!==cmd.on){
        if(radio)x.expected.fill(false);
        x.expected[i]=cmd.on;
        x.target=x.before.controls[i];
        clicked=true;
        HTMLElement.prototype.click.call(x.target);
        x.target=null;
        check(x.seen.length===3,'draft-effect');
      }
      fresh(x);
      return {ok:true,clicked};
    }catch(e){
      return {ok:false,clicked,reason:['draft-agent-answer','draft-navigation-unsafe','draft-discovery-ambiguous','draft-link-mismatch','draft-receipt-mismatch','draft-not-empty','draft-workflow-changed','draft-record-mismatch','draft-record-unavailable','draft-effect','draft-radio-group','draft-agent-action','draft-changed','draft-instruction-changed','draft-image-overlap',
        'draft-table-ambiguous','draft-columns-ambiguous',
        'dispatch-expired'].includes(e.message)?e.message:'draft-unavailable'};
    }
  };
}
module.exports=install;
