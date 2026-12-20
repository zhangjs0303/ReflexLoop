'use strict';

// No game, account, IO, timer, or action backend here. The host supplies
// ordered skills, one observation per step and the real action receipt.
// A run can grant one consultation, never a retry on a failed action.
function createSkillRun({match,allowModel=false,limit=10}){
  if(typeof match!=='function'||typeof allowModel!=='boolean'||
    !Number.isSafeInteger(limit)||limit<1||limit>10)throw TypeError('Invalid skill run');
  const seen=new WeakSet();
  let open=true,pending=null,available=allowModel,successes=0;
  function next(observation,skills){
    if(!open||pending)throw Error('No new decision while stopped or awaiting a receipt');
    if(!observation||typeof observation!=='object'||seen.has(observation)||!Array.isArray(skills))
      throw TypeError('Expected a fresh observation and a skill list');
    seen.add(observation);
    open=false; // Any exception from perception stops here, before escalation.
    let checked=0,action=null;
    for(const skill of skills){
      checked++;
      const candidate=match(observation,skill);
      if(candidate===null)continue;
      if(candidate===undefined||typeof candidate?.then==='function')throw TypeError('Expected a synchronous match or null');
      action=candidate;
      break;
    }
    const hit=action===null?null:checked;
    const source=hit?'local':available?'model':'miss';
    const choice=Object.freeze({source,checked,hit,action});
    if(source==='miss')return choice;
    if(source==='model')available=false;
    pending=choice;
    return choice;
  }
  function acknowledge(choice,ok){
    if(!pending||choice!==pending)throw Error('Mismatched receipt');
    pending=null;
    if(ok!==true)return false;
    successes++;
    open=successes<limit;
    return open;
  }
  return Object.freeze({next,acknowledge});
}
module.exports={createSkillRun};
