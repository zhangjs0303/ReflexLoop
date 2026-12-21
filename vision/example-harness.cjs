'use strict';

// Use a fixed goal or a bounded set of host-issued goals on one exclusive host.
// Pass an existing screenshot-only decision/review pair. For an authorized
// DeepSeek Harness session, see README.md. No model is started on import.
const {attachVisionDriver}=require('./agent-driver.cjs');
function createVisionRouter(config={}){
  const {settings,policy}=require('./vision-router.cjs').options(config);
  return connect(settings,false,policy);
}
function connectVision(options){
  if(options?.review!==undefined)throw Error('review-requires-router');
  return connect(options,false);
}
async function openStoredVision(options){
  if(options?.review!==undefined)throw Error('review-requires-router');
  return connect(options,true);
}
function connect({host,goal,vision,verifyLocal,factorLimit=12,auditEvery=8,sceneLimit=1,reorder=false,auto=false,bindings=false,
  shadowMatches=2,memory,visualMatch=false,visualProfiles,adaptive=false,direct=false,measure=false,checkOutcome}={},persist,router){
  if(!router&&(typeof goal!=='string'||!goal.trim()||goal.length>1000)||
      typeof vision?.decide!=='function'||typeof vision?.verify!=='function')
    throw Error('invalid-vision-agent');
  if(typeof measure!=='boolean')throw Error('invalid-measure');
  const meter=measure?require('./vision-timing.cjs').createMeter():undefined;
  let decisions=0,reviews=0,localChecks=0;
  if(verifyLocal!==undefined&&typeof verifyLocal!=='function')throw Error('invalid-check');
  let waitMs=0;
  // The reviewer always gets the same fields, whether or not the decision
  // was local. Never expose clicks, candidates, previous frames or routes.
  function reviewAfter({goal,after,signal}){
    reviews++;
    const review=()=>vision.verify({goal,after},{signal});
    return meter?meter.phase('reviewMs',review):review();
  }
  const driver=attachVisionDriver({
    host,factorLimit,auditEvery,sceneLimit,reorder,auto,bindings,shadowMatches,memory,goal,visualMatch,visualProfiles,adaptive,direct,checkOutcome,
    async perform({png,click,signal,taskGoal}){
      const target=router?taskGoal:goal;
      decisions++;
      const decide=()=>vision.decide({
        goal:target,png,width:png.readUInt32BE(16),height:png.readUInt32BE(20)
      },{signal});
      const t=router?performance.now():0;
      const choice=await (meter?meter.phase('decisionMs',decide):decide());
      if(router)waitMs=performance.now()-t;
      if(choice?.op==='stop')return choice;
      const after=await click(choice);
      const u=router?performance.now():0;
      const accepted=await reviewAfter({goal:target,after,signal});
      // When review is mandatory on both paths, only decision time can
      // be avoided. Never admit a cheap decision on a costly review alone.
      if(router&&!router.agentReview)waitMs+=performance.now()-u;
      return accepted;
    },
    verifyLocal:router?.agentReview?reviewAfter:verifyLocal===undefined?undefined:async record=>{
      localChecks++;
      return meter?meter.phase('localCheckMs',()=>verifyLocal(record)):verifyLocal(record);
    }
  },persist,meter,router&&{...router,agentWait:()=>waitMs});
  const expose=worker=>Object.freeze({
    ...worker,...meter?.expose(worker),
    counts:()=>({decisions,reviews,localChecks})
  });
  return persist?driver.then(expose):expose(driver);
}
module.exports={connectVision,openStoredVision,createVisionRouter,
  createTargetRouter:require('./target-router.cjs').createTargetRouter};
