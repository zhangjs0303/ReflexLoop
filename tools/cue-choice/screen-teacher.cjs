'use strict';
// Private bridge. No OCR output, candidate rows, desired switch state,
// coordinates, prior screen, or local prediction is sent to the CLI.
const {createTableReader,createSwitchReader}=require('../../vision/harness.cjs');
function createScreenTeacher(ask){
  const table=createTableReader({allowScreenshots:true});
  const read=createSwitchReader({allowScreenshots:true});
  const session=new AbortController();
  let events=[];
  async function call(role,png,goal,{signal,guard}){
    const event={role,outcome:'preflight'};
    events.push(event);
    const joined=AbortSignal.any([session.signal,signal]);
    async function beforeSend(frame){
      joined.throwIfAborted();
      const ok=await ask(role==='sheet'?'sheetUpload':'switchUpload',
        {png:frame.png.toString('base64'),goal:frame.goal});
      joined.throwIfAborted();
      event.outcome=ok===true?'authorized':'denied';
      return ok===true;
    }
    try{
      const opts={signal:joined,beforeSend,guard};
      const result=role==='sheet'
        ?await table({png,width:png.readUInt32BE(16),height:png.readUInt32BE(20),goal},opts)
        :await read({png,text:goal},opts);
      event.outcome=result.op;
      return result;
    }catch(err){
      if(event.outcome==='denied')return {op:'stop'};
      event.outcome=joined.aborted?'cancelled':'failed';
      throw err;
    }
  }
  return Object.freeze({
    cancel:()=>session.abort(),
    reset:()=>{events=[];},
    trace:()=>events.map(e=>({...e})),
    async choose(png,instruction,opts){
      const answer=await call('sheet',png,instruction,opts);
      return answer.op==='select'?answer.text:null;
    },
    state:({png,text},opts)=>call('switch',png,text,opts)
  });
}
module.exports={createScreenTeacher};
