'use strict';

// A passive Playwright/Chromium adapter for an exclusive, reversible preview.
// The host owns the CSS allowlist and must freeze the interaction and authorize
// the eventual click separately. Matching screenshots cannot attest semantics.
const {rasterOf}=require('./highlight.cjs');
const busy=new WeakSet();
const unavailable=()=>Object.assign(Error('web-targets-unavailable'),{code:'web-targets-unavailable'});
const need=ok=>{if(!ok)throw unavailable();};

// Runs in an isolated world. The first call pins the elements inside Chromium.
// The second checks identity and layout again and only exports plain data.
function inspect(selector,width,height,prior){
  function check(ok){if(!ok)throw Error('unsupported');}
  check(top===window&&!frames.length&&document.visibilityState==='visible'&&document.hasFocus()&&
    !document.fullscreenElement&&!document.pointerLockElement&&document.fonts.status==='loaded'&&
    !document.getAnimations().length&&innerWidth===width&&innerHeight===height&&
    visualViewport.scale===1&&!visualViewport.offsetLeft&&!visualViewport.offsetTop);
  const nodes=[...document.querySelectorAll(selector)];
  check(nodes.length>0&&nodes.length<=128);
  const names=new Set(),controls=new Set(),boxes=[],ink=[];
  const overlap=(a,b)=>a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top;
  const clean=s=>s.trim().replace(/[ \t\r\n]+/gu,' ');
  const disabled='[inert],[hidden],:disabled,[disabled],[aria-hidden="true" i],'+
    '[aria-disabled="true" i],[aria-readonly="true" i],[contenteditable],[draggable="true" i]';
  function visible(el){
    const s=getComputedStyle(el);
    check(el instanceof HTMLElement&&!el.shadowRoot&&!el.matches(disabled)&&
      s.visibility==='visible'&&s.opacity==='1'&&s.pointerEvents!=='none'&&
      s.contentVisibility!=='hidden'&&s.zoom==='1'&&s.transform==='none'&&s.scale==='none'&&
      s.rotate==='none'&&s.translate==='none'&&s.filter==='none'&&s.clipPath==='none'&&
      s.clip==='auto'&&s.maskImage==='none'&&s.mixBlendMode==='normal');
  }
  const rows=nodes.map(el=>{
    const role=el.getAttribute('role');
    check(el.matches('button,label,span,div')&&(role?
      ['button','radio','checkbox','switch','tab','option'].includes(role):el.matches('button,label')));
    check(!el.closest('a,dialog,[popover]')&&!(el.form&&el.matches('button')&&el.type!=='button'));
    check(!el.parentElement?.closest('button,label,[role=button],[role=checkbox],[role=radio]'));
    for(let p=el;p;p=p.parentElement)visible(p);
    const control=el instanceof HTMLLabelElement?el.control:null;
    if(el.matches('label')){
      check(control instanceof HTMLInputElement&&['radio','checkbox'].includes(control.type)&&
        !control.closest(disabled)&&!control.readOnly&&!controls.has(control));
      controls.add(control);
    }
    // Exactly one nonempty text leaf. A label may wrap its own native control.
    const walker=document.createTreeWalker(el,NodeFilter.SHOW_ELEMENT|NodeFilter.SHOW_TEXT);
    let leaf;
    for(let n=walker.nextNode();n;n=walker.nextNode()){
      if(n.nodeType===Node.TEXT_NODE){
        if(!n.data.trim())continue;
        check(!leaf);leaf=n;
      }else{
        check(n===control||n.matches('span,b,strong,i,em,small'));
        check(!n.matches('[role],[aria-label],[aria-labelledby]'));
        visible(n);
      }
    }
    check(leaf&&el.getClientRects().length===1);
    const style=getComputedStyle(leaf.parentElement);
    check(style.webkitTextSecurity==='none'&&style.textTransform==='none'&&
      style.writingMode==='horizontal-tb'&&parseFloat(style.fontSize)>=6&&
      !/^rgba\(/.test(style.webkitTextFillColor)&&!el.hasAttribute('aria-labelledby'));
    const text=el.innerText.trim();
    check(text&&text.length<=256&&clean(text)===clean(leaf.data)&&
      !/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(text)&&
      (!el.hasAttribute('aria-label')||el.getAttribute('aria-label')===text));
    const key=text.normalize('NFKC').replace(/\s+/gu,' ').toLowerCase();
    check(!names.has(key));names.add(key);
    const r=el.getBoundingClientRect();
    check(r.left>=0&&r.top>=0&&r.right<=width&&r.bottom<=height&&!boxes.some(b=>overlap(r,b)));
    boxes.push(r);
    const x=Math.ceil(r.left),y=Math.ceil(r.top),w=Math.floor(r.right)-x,h=Math.floor(r.bottom)-y;
    const hit=(a,b)=>el.contains(document.elementFromPoint(a,b));
    check(w>=2&&h>=2&&hit(x+Math.floor(w/2),y+Math.floor(h/2)));
    const range=document.createRange();
    range.selectNodeContents(leaf);
    const t=range.getBoundingClientRect();
    check(t.width>0&&t.height>0&&t.left>=r.left&&t.right<=r.right&&t.top>=r.top&&t.bottom<=r.bottom);
    for(const part of range.getClientRects())check(part.top<t.top+t.height/2&&part.bottom>t.top+t.height/2);
    for(const a of [t.left+.5,t.left+t.width/2,t.right-.5])
      for(const b of [t.top+.5,t.top+t.height/2,t.bottom-.5])check(hit(a,b));
    ink.push([Math.floor(t.left),Math.floor(t.top),Math.ceil(t.right),Math.ceil(t.bottom)]);
    return {text,x,y,width:w,height:h};
  });
  // Even pointer-events:none content can obscure visible text. Reject mixed
  // paint over any authorized rectangle, including generated CSS content.
  const all=document.querySelectorAll('*');
  check(all.length<=4096);
  for(const el of all){
    if(!el.getClientRects().length)continue;
    for(const pseudo of ['::before','::after'])
      check(['none','normal'].includes(getComputedStyle(el,pseudo).content));
    for(const r of el.getClientRects())for(let i=0;i<nodes.length;i++)
      if(overlap(r,boxes[i]))check(el.contains(nodes[i])||nodes[i].contains(el));
  }
  if(!prior)return {nodes,rows,ink};
  check(nodes.every((el,i)=>el===prior.nodes[i])&&JSON.stringify([rows,ink])===JSON.stringify([prior.rows,prior.ink]));
  return {rows,ink};
}

// A range containing only flat background is not evidence of visible text.
function hasContrast(image,[left,top,right,bottom]){
  const first=image.rgb(left,top);
  for(let y=top;y<bottom;y++)for(let x=left;x<right;x++){
    if(image.rgb(x,y).some((v,i)=>Math.abs(v-first[i])>=12))return true;
  }
  return false;
}

function createWebTargets(options){
  need(options&&Object.hasOwn(options,'page')&&Object.hasOwn(options,'selector'));
  const {page,selector}=options;
  need(typeof selector==='string'&&selector.trim()&&selector.length<=2048&&
    ['context','isClosed','mainFrame','screenshot','viewportSize','on','off'].every(k=>typeof page?.[k]==='function')&&
    !page.isClosed());
  return async function readTargets({png,width,height,version}={},{signal}={}){
    need(!busy.has(page)&&(signal===undefined||signal instanceof AbortSignal)&&
      Buffer.isBuffer(png)&&png.length<=8388608&&
      (typeof version==='string'&&version.trim()&&version.length<=1024||Number.isSafeInteger(version)&&version>=0));
    signal?.throwIfAborted();
    const pinned=Buffer.from(png),main=page.mainFrame();
    const events=['framenavigated','frameattached','framedetached','close','crash','popup','dialog','download'];
    let session,changed=false;
    function invalidate(){changed=true;}
    function guard(){
      signal?.throwIfAborted();
      const v=page.viewportSize();
      need(!changed&&!page.isClosed()&&page.mainFrame()===main&&v?.width===width&&v.height===height);
    }
    async function snapshot(){
      guard();
      const shot=await page.screenshot({type:'png',scale:'css',fullPage:false,caret:'initial'});
      guard();
      need(Buffer.isBuffer(shot)&&pinned.equals(shot)&&pinned.equals(png));
    }
    busy.add(page);
    try{
      for(const event of events)page.on(event,invalidate);
      guard();
      const image=rasterOf(pinned);
      need(image.width===width&&image.height===height);
      await snapshot();
      session=await page.context().newCDPSession(page);
      guard();
      const {frameTree}=await session.send('Page.getFrameTree');
      need(!frameTree.childFrames?.length);
      const {executionContextId}=await session.send('Page.createIsolatedWorld',{
        frameId:frameTree.frame.id,worldName:'ReflexLoop visible controls'});
      async function scan(prior){
        guard();
        const args=[selector,width,height].map(value=>({value}));
        if(prior)args.push({objectId:prior});
        const {result,exceptionDetails}=await session.send('Runtime.callFunctionOn',{
          executionContextId,functionDeclaration:inspect.toString(),arguments:args,returnByValue:!!prior});
        guard();
        need(!exceptionDetails);
        return result;
      }
      const {objectId}=await scan();
      need(objectId);
      await snapshot();
      const {rows,ink}=(await scan(objectId)).value;
      need(rows.length&&ink.every(rect=>hasContrast(image,rect)));
      await session.detach();session=null;
      guard();need(pinned.equals(png));
      return rows;
    }catch{
      signal?.throwIfAborted();
      throw unavailable();
    }finally{
      if(session)await session.detach().catch(()=>{});
      for(const event of events)page.off(event,invalidate);
      busy.delete(page);
    }
  };
}
module.exports={createWebTargets};
