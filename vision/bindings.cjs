'use strict';

// Learn how an agent points into a reversible, single-choice surface.
// No prompt, setting for "the source", filename convention, answer, or
// label index. The host provides ALL visible text and option rectangles.
// A host must pin pixels, underlying control, focus and intent at input.
const {createHash}=require('node:crypto');
const {isProxy}=require('node:util/types');
const {rgbPlane}=require('./highlight.cjs');
const need=(ok,code='invalid-receipt')=>{if(!ok)throw Error(code);};
const num=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
const valid=(v,max)=>typeof v==='string'&&v.trim()===v&&v.length>0&&v.length<=max&&
  !/[\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069\uD800-\uDFFF]/u.test(v);
const digest=value=>createHash('sha256').update(value).digest('hex');
const hash=v=>digest(JSON.stringify(v));
function fields(raw,allowed){
  need(raw&&typeof raw==='object'&&!isProxy(raw)&&Object.getPrototypeOf(raw)===Object.prototype);
  const desc=Object.getOwnPropertyDescriptors(raw),v=Object.create(null);
  for(const k of Reflect.ownKeys(desc)){
    need(allowed.includes(k)&&desc[k].enumerable&&Object.hasOwn(desc[k],'value'));
    v[k]=desc[k].value;
  }
  return v;
}
const overlap=(a,b)=>a.x<b.x+b.width&&b.x<a.x+a.width&&a.y<b.y+b.height&&b.y<a.y+a.height;
const inside=(p,r)=>r.x<=p.x&&p.x<r.x+r.width&&r.y<=p.y&&p.y<r.y+r.height;
const center=r=>({op:'click',x:r.x+Math.floor(r.width/2),y:r.y+Math.floor(r.height/2)});
const compare=(a,b)=>a.y-b.y||a.x-b.x;
function copy(raw){
  const {png,nodes}=fields(raw,['png','nodes']);
  need(!isProxy(png)&&Buffer.isBuffer(png)&&png.length<=8388608);
  need(!isProxy(nodes)&&Array.isArray(nodes)&&Object.getPrototypeOf(nodes)===Array.prototype&&
    num(nodes.length,3,96)&&Reflect.ownKeys(nodes).length===nodes.length+1);
  const items=[];
  for(let i=0;i<nodes.length;i++){
    const d=Object.getOwnPropertyDescriptor(nodes,String(i));
    need(d?.enumerable&&Object.hasOwn(d,'value'));
    const n=fields(d.value,['role','text','x','y','width','height','selected']);
    need(['item','label'].includes(n.role)&&valid(n.text,240)&&typeof n.selected==='boolean'&&
      (!n.selected||n.role==='item')&&num(n.x,0,8191)&&num(n.y,0,8191)&&
      num(n.width,2,8192)&&num(n.height,2,8192)&&!items.some(p=>overlap(p,n)));
    items.push({...n});
  }
  return {png:Buffer.from(png),nodes:items};
}
function view({png,nodes},before){
  const {width,height,pixels}=rgbPlane(png);
  const labels=[],items=[],boxes=[];
  let selected=-1,blank=false;
  for(const n of [...nodes].sort(compare)){
    const {x,y,width:w,height:h,role}=n;
    need(x+w<=width&&y+h<=height);
    boxes.push([role,x,y,w,h]);
    const patch=createHash('sha256');
    let ink=false,first=pixels.readUIntBE(3*(y*width+x),3);
    for(let j=y;j<y+h;j++){
      const line=3*(j*width+x),end=line+3*w;
      patch.update(pixels.subarray(line,end));
      if(!ink)for(let i=line;i<end;i+=3){
        if(pixels.readUIntBE(i,3)!==first){ink=true;break;}
      }
      pixels.fill(0,line,end);
    }
    if(!ink)blank=true;
    if(n.selected){need(!before&&selected<0);selected=items.length;}
    const entry={name:digest(n.text),paint:patch.digest('hex'),point:center(n),box:n};
    (role==='label'?labels:items).push(entry);
  }
  need(num(labels.length,1,32)&&num(items.length,2,64));
  const menu=items.map(n=>n.name),names=labels.map(n=>n.name);
  const shape=hash([width,height,boxes,digest(pixels)]);
  const token=hash([shape,names,menu]);
  const unique=new Set(menu).size===menu.length;
  const anchors=names.map(k=>menu.indexOf(k));
  return {shape,token,labels,items,selected,anchors,usable:!blank&&unique};
}

// All static surroundings and every unclicked region must be unchanged.
// A new highlight alone cannot establish correctness, hence the separate
// mandatory host receipt even when the predicted item was selected.
function effect(a,b,action){
  const {op,x,y}=fields(action,['op','x','y']);
  need(op==='click'&&num(x,0,8191)&&num(y,0,8191));
  const row=a.items.findIndex(e=>inside({x,y},e.box));
  if(row<0||a.token!==b.token||b.selected!==row||
    !a.labels.every((e,j)=>e.paint===b.labels[j].paint)||
    !a.items.every((e,j)=>(e.paint!==b.items[j].paint)===(row===j)))return -1;
  return row;
}

// For a given first observation we only need one constant row, one
// literal, and one relative displacement per possible text reference.
// Subsequent observations can remove programs but never add a lucky rule.
function candidates(v,row){
  const choices=[{kind:'row',position:row},{kind:'literal',name:v.items[row].name}];
  for(const [j,at] of v.anchors.entries())if(at>=0)
    choices.push({kind:'relative',source:j,offset:row-at});
  return choices;
}
function locate(rule,v){
  if(rule.kind==='row')return rule.position;
  if(rule.kind==='literal')return v.items.findIndex(n=>n.name===rule.name);
  const origin=v.anchors[rule.source],i=origin+rule.offset;
  return origin>=0&&i>=0&&i<v.items.length?i:-1;
}
function profile(v){
  const entry=e=>({name:e.name,paint:e.paint,varied:false});
  return {shape:v.shape,labels:v.labels.map((e,i)=>({
    ...entry(e),linked:v.anchors[i]>=0})),items:v.items.map(entry)};
}
function matches(p,v,guard){
  // A caption may coincidentally equal an option. Once a rule is ready,
  // a first change to any previously constant caption or option is a new
  // context, even if the new wording still matches another option.
  const fits=(n,here,variable)=>n.name===here.name?n.paint===here.paint:
    variable&&(!guard||n.varied);
  return p.shape===v.shape&&p.labels.every((n,i)=>
    (!n.linked||v.anchors[i]>=0)&&fits(n,v.labels[i],n.linked))&&
    p.items.every((n,i)=>fits(n,v.items[i],true));
}
function noteChanges(p,v){
  for(const role of ['labels','items'])for(const [i,n] of p[role].entries())
    if(n.name!==v[role][i].name)n.varied=true;
}

// A layout may move or transpose independent caption/value pairs. Resolve
// all pairs afresh; never break a geometric tie by reading order or by
// looking at the previous answer. A label that doubles as a choice is a
// potential value. All remaining labels are protected context.
function associations(v){
  if(!v.usable || new Set(v.labels.map(x=>x.name)).size!==v.labels.length)return;
  const fixed=[],attached=new Set(),links=new Map();
  const adjacent=(c,b)=>{
    const left=b.x-c.x-c.width,top=b.y-c.y-c.height;
    return (c.y===b.y&&c.height===b.height&&left>=0&&left<=24)||
      (c.x===b.x&&c.width===b.width&&top>=0&&top<=24);
  };
  for(const [i,n] of v.labels.entries())if(v.anchors[i]<0)fixed.push(n);
  for(const [i,n] of v.labels.entries()){
    if(v.anchors[i]<0)continue;
    const possible=fixed.filter(c=>adjacent(c.box,n.box));
    if(possible.length!==1||attached.has(possible[0].name))return;
    attached.add(possible[0].name);links.set(i,possible[0].name);
  }
  if(!links.size)return;
  // Distinguish stand-alone text (e.g. directions) from field captions.
  const schema=hash([fixed.filter(x=>!attached.has(x.name)).map(x=>x.name),
    [...attached].sort()]);
  return {schema,links};
}
const grant=raw=>fields(raw,['targetScope','preserveCaptions']);

function createBindingLoop(options={}){return makeBindingLoop(options);}
function makeBindingLoop(options,session){
  const {shadowMatches=2,auditEvery=8}=fields(options,['shadowMatches','auditEvery']);
  need(num(shadowMatches,2,16)&&num(auditEvery,2,64),'invalid-options');
  const revisions=new Map(),known=new Set(),outputs=new Set();
  let scope,last,locked,busy=false,policy,list,checks,sinceAudit,suspended;
  let geometry,frozen,progress;
  function reset(id){
    scope=id;
    const old=revisions.get(scope);
    last=old?.last??0;locked=old?.locked??false;
    policy=geometry=frozen=undefined;known.clear();outputs.clear();list=[];checks=sinceAudit=0;suspended=false;
  }
  reset(session?.scope);
  if(session){
    last=session.floor;locked=session.locked;
    if(session.rule){
      const {count,schema,caption,audits}=session.rule;
      frozen={count,schema,caption};checks=shadowMatches;
      sinceAudit=audits;list=[{kind:'caption'}];
    }else if(session.retainProgress&&!locked){
      progress=require('./binding-progress.cjs').collection(session.progress,last,shadowMatches);
      if(progress.state){
        ({policy,geometry,list,checks}=progress.state);
        for(const id of progress.state.known)known.add(id);
        for(const id of progress.state.outputs)outputs.add(id);
        progress.state=null;
      }
      session.progress=null;
    }
  }
  const stats=()=>({candidates:list.length,examples:frozen?.count??known.size,checks,suspended,locked});
  function forget(){need(!busy,'already-running');revisions.clear();reset();}
  // One-way change of mode. No transferable object, persisted permissions,
  // source examples or target-side training. On failure do not cross scopes.
  function freeze(options){
    need(!busy,'already-running');
    const {targetScope,preserveCaptions}=grant(options);
    if(preserveCaptions!==true||!valid(targetScope,1024)||revisions.has(targetScope)||
      revisions.size>=128||!sealRule())return false;
    scope=targetScope;last=0;
    revisions.clear();revisions.set(scope,{last,locked});
    return true;
  }
  function sealRule(){
    const rule=list[0];
    if(locked||suspended||frozen||checks<shadowMatches||
      !geometry||list.length!==1||rule.kind!=='relative'||rule.offset!==0||
      !geometry.links.has(rule.source)||!policy.items.every(n=>n.varied)||
      !policy.labels.every((n,i)=>n.linked===geometry.links.has(i)&&n.linked===n.varied))return false;
    frozen={count:known.size,schema:geometry.schema,caption:geometry.links.get(rule.source)};
    progress?.dispose();progress=undefined;
    policy=geometry=undefined;known.clear();outputs.clear();list=[{kind:'caption'}];
    return true;
  }
  function veto(){suspended=true;list=[];checks=0;}
  function predict(v){
    if(suspended)return {miss:'suspended'};
    if(!v.usable)return {miss:'unavailable'};
    if(frozen){
      const current=associations(v);
      if(current?.schema!==frozen.schema)return {miss:'context-changed'};
      for(const [i,caption] of current.links)if(caption===frozen.caption)return {row:v.anchors[i]};
      return {miss:'context-changed'};
    }
    if(!policy)return {miss:'collecting'};
    if(!matches(policy,v,checks>=shadowMatches))return {miss:'context-changed'};
    if(list.length!==1)return {miss:'ambiguous'};
    const row=locate(list[0],v);
    if(row<0)return {miss:'unavailable'};
    return {row};
  }
  function observe(v,row,proposal,out,visible){
    if(suspended||!v.usable)return;
    if(frozen){
      // An independent review can disqualify a frozen rule, never amend it.
      if(proposal.row===undefined)return;
      out.agreed=proposal.row===row;
      if(!out.agreed){out.counterexample=true;return veto();}
      sinceAudit=0;return;
    }
    if(policy&&!matches(policy,v,checks>=shadowMatches)){
      // All checks may have agreed before the final option ever changed.
      // A partial rule has no input authority. Accept a first late change
      // only after independent verification, with the same static context,
      // geometry and surviving same-name relation. Start checks over.
      if(!progress||!geometry||list.length!==1||list[0].kind!=='relative'||
         list[0].offset!==0||!matches(policy,v,false))return;
      const other=associations(visible);
      if(other?.schema!==geometry.schema||other.links.size!==geometry.links.size||
        [...geometry.links].some(([i,name])=>other.links.get(i)!==name))return;
      checks=sinceAudit=0;
    }
    const chosen=v.items[row].name,seen=known.has(v.token);
    if(proposal.row!==undefined)out.agreed=proposal.row===row;
    // Every surviving program agreed with every previous selection.
    // On a repeated input all therefore reproduce its original row.
    // This removes the need to log a per-view click or answer.
    if(seen&&list.some(r=>locate(r,v)!==row)){out.counterexample=true;return veto();}
    if(!seen&&known.size>=128)return veto();
    if(!policy){
      geometry=associations(visible);
      policy=profile(v);list=candidates(v,row);
    }else{
      if(geometry){
        const other=associations(visible);
        if(other?.schema!==geometry.schema||other.links.size!==geometry.links.size||
          [...geometry.links].some(([i,name])=>other.links.get(i)!==name))geometry=undefined;
      }
      const old=list.length;
      list=list.filter(r=>locate(r,v)===row);
      if(list.length!==old){checks=sinceAudit=0;out.counterexample=true;}
    }
    noteChanges(policy,v);
    if(out.agreed===true){
      sinceAudit=0;
      // A copied receipt or different distractors with the same answer
      // cannot count as distinct checks of a variable binding.
      if(!seen&&checks<shadowMatches&&
          (list[0].kind==='literal'||!outputs.has(chosen))){
        out.shadowAccepted=true;
        checks++;
      }
    }
    known.add(v.token);outputs.add(chosen);
    if(!list.length)veto();
  }
  async function run(raw,prepared){
    need(!busy,'already-running');busy=true;
    const out={eligible:false,audit:false,shadowAccepted:false,agreed:null,counterexample:false};
    let route='none',reason='invalid-request';
    const finish=(status,why=reason)=>({status,route,reason:why,...out,...stats()});
    const fail=why=>{locked=true;return finish('inspect',why);};
    try{
      const {scope:id,version,before,perform,tryLocal}=
        fields(raw,['scope','version','before','perform','tryLocal']);
      need(valid(id,1024)&&num(version,1,Number.MAX_SAFE_INTEGER)&&typeof perform==='function'&&
        (tryLocal===undefined||typeof tryLocal==='function'));
      if(frozen&&scope!==id)return finish('handoff','scope-mismatch');
      if(scope!==id){
        if(!revisions.has(id)&&revisions.size>=128){
          reset();locked=true;return finish('handoff','scope-limit');
        }
        reset(id);
      }
      if(locked)return finish('handoff','needs-reset');
      if(version<=last)return finish('handoff','stale-version');
      last=version;reason='invalid-image';
      // Only the private profile router can supply an already validated
      // frame. The public (volatile) loop ignores extra arguments.
      const reused=session?.profileRouter&&prepared;
      const pinned=reused?prepared.pinned:copy(before),a=reused?prepared.features:view(pinned,true);
      const features=progress?progress.encode(a):a;
      const proposal=predict(features),guess=proposal.row!==undefined;
      out.eligible=guess&&checks>=shadowMatches&&(!session||!!frozen);
      out.audit=out.eligible&&(sinceAudit>=auditEvery-1||session?.auditDue?.()===true);
      // Stored sessions compile only portable caption matches. A fixed
      // row can pass the ordinary shadow checks and still be unsafe here.
      const local=out.eligible&&!out.audit&&!!tryLocal;
      route=local?'local':'agent';
      reason=out.audit?'audit':local?'promoted':out.eligible?'observe':guess?'shadow':proposal.miss;
      const point=guess?a.items[proposal.row].point:null;
      const response=local?await tryLocal({version,before:copy(pinned),action:{...point}}):await perform();
      const receipt=fields(response,local?['after','verified']:['after','verified','action']);
      if(!local&&Object.keys(receipt).length===1&&receipt.action&&fields(receipt.action,['op']).op==='stop'){
        locked=true;return finish('stopped','agent-deferred');
      }
      if(receipt.verified!==true)return fail('unverified');
      const b=view(copy(receipt.after),false);
      const row=effect(a,b,local?point:receipt.action);
      if(row<0||local&&row!==proposal.row)return fail('unexpected-effect');
      if(local)sinceAudit++;
      else {
        observe(features,row,proposal,out,a);
        if(session&&!frozen)sealRule();
      }
      return finish('selected');
    }catch{
      return route==='none'?finish('handoff',reason):fail('uncertain-action');
    }finally{
      if(scope!==undefined)revisions.set(scope,{last,locked});
      busy=false;
    }
  }
  if(session)return Object.freeze({run,stats,dispose(){progress?.dispose();},partial(){
    need(!busy,'already-running');
    return !locked&&!suspended&&progress?progress.save({policy,geometry,list,checks,known,outputs}):null;
  },checkpoint(){
    need(!busy,'already-running');
    return !locked&&!suspended&&frozen?{...frozen,audits:sinceAudit}:null;
  }});
  return Object.freeze({run,stats,forget,freeze,discardViews(){
    need(!busy,'already-running');
    if(frozen){veto();locked=true;return;}
    reset();
  }});
}
// Construction of a resumed engine stays private. No public constructor
// accepts a rule, a checkpoint object or an already trusted JSON document.
function openStoredBinding(raw){
  function prepare(before){
    const pinned=copy(before),features=view(pinned,true);
    return {pinned,features,schema:associations(features)?.schema};
  }
  return require('./binding-store.cjs').useStore(raw,makeBindingLoop,{fields,valid,hash,num,prepare});
}
module.exports={createBindingLoop,openStoredBinding};
Object.defineProperty(module.exports,'copyBindingView',{value:copy});
Object.defineProperty(module.exports,'readBindingGrant',{value:grant});
Object.defineProperty(module.exports,'readBindingMemory',{value:raw=>fields(raw,[
  'memoryDir','scope','policyId','retainRule','preserveCaptions','retentionMs','retainProgress','profileLimit'])});
// Reuse the same pure candidate enumerator and evaluator in the optional
// offline walkthrough. Non-enumerable: not a package-level command.
Object.defineProperty(module.exports,'programs',{value:Object.freeze({candidates,locate})});
