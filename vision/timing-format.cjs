'use strict';
const phases={captureMs:'初次取图',decisionMs:'代理决策',actMs:'宿主执行',reviewMs:'代理复核',localCheckMs:'本地检查',outcomeMs:'业务核验',receiptMs:'最终读回',otherMs:'其他处理'};
const phaseKeys=Object.keys(phases),counts=['decisions','reviews','localChecks','outcomeChecks'];
const keys=['elapsedMs',...phaseKeys,'dispatchMs',...counts,'attempted','pendingHost','route','status'];
const statuses={selected:'完成',inspect:'待检查',handoff:'交还控制',stopped:'停手'};
const routes={agent:'原代理',local:'本地',none:'未分派'};
const maxBytes=8*1024*1024,maxRows=10000;
const validTime=v=>Number.isFinite(v)&&v>=0&&v<=Number.MAX_SAFE_INTEGER;
const invalid=()=>{throw Error('invalid');};
function decode(text){
  if(typeof text!=='string'||text.length>maxBytes||(/[^\x00-\x7F]/.test(text)&&new TextEncoder().encode(text).length>maxBytes))invalid();
  const list=JSON.parse(text);
  if(!Array.isArray(list)||!list.length||list.length>maxRows)invalid();
  // Only protocol field names and closed enums may be strings. No permitted
  // name or value contains a colon. Count delimiters before accepting a
  // parsed record, so a duplicate member cannot silently replace a field.
  let n=0;
  for(let i=0;i<text.length;i++)if(text[i]===':')n++;
  if(n!==list.length*keys.length)invalid();
  let total=0;
  for(const row of list){
    if(!row||Array.isArray(row)||typeof row!=='object'||Object.keys(row).length!==keys.length||
       !keys.every(k=>Object.hasOwn(row,k)))invalid();
    if(!validTime(row.elapsedMs)||!validTime(total+=row.elapsedMs)||
       !phaseKeys.every(k=>validTime(row[k]))||
       Math.abs(phaseKeys.reduce((a,k)=>a+row[k],0)-row.elapsedMs)>1e-5||
       !counts.every(k=>row[k]===0||row[k]===1)||
       typeof row.attempted!=='boolean'||typeof row.pendingHost!=='boolean'||
       typeof row.route!=='string'||!Object.hasOwn(routes,row.route)||
       typeof row.status!=='string'||!Object.hasOwn(statuses,row.status)||
       (row.attempted?(!validTime(row.dispatchMs)||row.dispatchMs>row.elapsedMs):row.dispatchMs!==null)||
       (row.status==='selected'&&(!row.attempted||row.pendingHost||!(row.reviews||row.localChecks)))||
       (row.route==='none'&&row.attempted)||
       (row.route!=='agent'&&row.decisions)||
       (row.route!=='local'&&row.localChecks)||
       // A local decision may be checked by the agent instead of a local
       // verifier. The independent business check remains a separate phase.
       (row.reviews&&(row.localChecks||(row.route!=='local'&&!row.decisions)))||
       (row.outcomeChecks&&!(row.reviews||row.localChecks))||
       (!row.attempted&&(row.reviews||row.localChecks||row.actMs||row.receiptMs))||
       (row.attempted&&(row.dispatchMs+1e-5<row.captureMs+row.decisionMs||
          row.dispatchMs+row.actMs+row.reviewMs+row.localCheckMs+row.outcomeMs+row.receiptMs>row.elapsedMs+1e-5))||
       (!row.decisions&&row.decisionMs)||(!row.reviews&&row.reviewMs)||
       (!row.localChecks&&row.localCheckMs)||(!row.outcomeChecks&&row.outcomeMs))invalid();
  }
  return list;
}
function summarize(rows){
  if(!rows.length)return null;
  const sums={};
  for(const k of [...phaseKeys,...counts,'elapsedMs'])sums[k]=rows.reduce((a,r)=>a+r[k],0);
  const dispatch=rows.filter(r=>r.attempted).map(r=>r.dispatchMs).sort((a,b)=>a-b);
  const n=dispatch.length;
  return {...sums,n:rows.length,attempted:n,
    median:n?(dispatch[(n-1)>>1]+dispatch[n>>1])/2:null,
    slow:sums.decisionMs+sums.reviewMs,
    peak:Math.max(...phaseKeys.map(k=>sums[k])),
    completed:rows.filter(r=>r.status==='selected').length,
    local:rows.filter(r=>r.status==='selected'&&r.route==='local').length,
    localReviewed:rows.filter(r=>r.status==='selected'&&r.route==='local'&&r.reviews).length,
    inspect:rows.filter(r=>r.status==='inspect').length,
    handoff:rows.filter(r=>r.status==='handoff').length,
    stopped:rows.filter(r=>r.status==='stopped').length,
    pending:rows.filter(r=>r.pendingHost).length};
}
module.exports={decode,summarize,maxBytes};
