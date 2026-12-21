'use strict';

// The window is for initiating a reversible input, not for receiving its
// confirmation. It never races or detaches the host's I/O promise.
const {performance}=require('node:perf_hooks');
const invalid=()=>{throw Error('invalid-dispatch-commit');};
// The pixel adapter needs to check synchronous account and viewport state
// after the caller's validation but BEFORE taking the last clock reading.
// Preserve zero-argument callbacks on all existing public surfaces.
const pending=new WeakMap();
function checkedCommit(commit,check){
  const finish=pending.get(commit);
  if(finish)return finish(check);
  const approved=commit();
  if(approved===true)check();
  return approved;
}
function armDispatch(job,limitMs){
  const until=job.start+limitMs;
  let timer,closed=false,committedMs=null,expired=false;
  function expire(){
    if(closed||job.signal.aborted||committedMs!==null)return;
    expired=true;
    job.expireDispatch();
  }
  function tick(){
    if(closed||job.signal.aborted||committedMs!==null)return;
    const left=until-performance.now();
    if(left<=0)expire();
    else timer=setTimeout(tick,Math.ceil(left));
  }
  // The overall timeout takes precedence on a tie. A late JS timer must
  // never extend a window, even during synchronous image processing.
  if(until<job.deadline)tick();
  function guard(){
    if(committedMs===null&&until<job.deadline&&performance.now()>=until)expire();
    if(expired)throw Error('dispatch-expired');
    job.guard();
  }
  async function dispatch(send,validate){
    let open=true,used=false,violated=false;
    function commit(){return finish();}
    function finish(check){
      if(!open||closed||used){violated=true;invalid();}
      used=true;
      // The host calls this synchronously, after its own freshness checks,
      // immediately before input. Consume the grant before calling getters.
      validate();
      if(check)check();
      guard();
      if(violated)invalid();
      const now=performance.now();
      if(now>=job.deadline)job.guard();
      if(now>=until){expire();throw Error('dispatch-expired');}
      committedMs=now-job.start;
      clearTimeout(timer);
      return true;
    }
    try{
      guard();
      pending.set(commit,finish);
      const result=send(commit);
      const frame=result&&typeof result.then==='function'?await result:result;
      if(committedMs===null||violated)invalid();
      return frame;
    }finally{open=false;pending.delete(commit);}
  }
  function close(){
    closed=true;
    clearTimeout(timer);
    return Object.freeze({limitMs,committedMs,expired});
  }
  return {guard,dispatch,close,expired:()=>expired};
}
module.exports={armDispatch};
Object.defineProperty(module.exports,'checkedCommit',{value:checkedCommit});
