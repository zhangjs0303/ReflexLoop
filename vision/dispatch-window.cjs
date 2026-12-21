'use strict';

// The window is for initiating a reversible input, not for receiving its
// confirmation. It never races or detaches the host's I/O promise.
const {performance}=require('node:perf_hooks');
const invalid=()=>{throw Error('invalid-dispatch-commit');};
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
    function commit(){
      if(!open||closed||used){violated=true;invalid();}
      used=true;
      // The host calls this synchronously, after its own freshness checks,
      // immediately before input. Consume the grant before calling getters.
      validate();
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
      const result=send(commit);
      const frame=result&&typeof result.then==='function'?await result:result;
      if(committedMs===null||violated)invalid();
      return frame;
    }finally{open=false;}
  }
  function close(){
    closed=true;
    clearTimeout(timer);
    return Object.freeze({limitMs,committedMs,expired});
  }
  return {guard,dispatch,close,expired:()=>expired};
}
module.exports={armDispatch};
