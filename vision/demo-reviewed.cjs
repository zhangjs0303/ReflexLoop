'use strict';

// node demo-reviewed.cjs   Offline, in memory, no model or desktop access.
const assert=require('node:assert/strict');
const {createVisionRouter}=require('./index.cjs');
const {draw,click,pairs}=require('./test/visual-match.test.cjs');

const goals=['匹配上方图案','匹配下方图案'];
const screens=[0,1,2,3,4,5];
const tasks=screens.flatMap(i=>goals.map(goal=>({i,goal})));

// Stand-in for an existing agent. Only these two calls use the answer key.
// The reviewer sees neither the earlier prediction nor the host's state.
function scriptedAgent(calls){
  return {
    decide({goal,png}){
      calls.decisions++;
      const i=screens.find(i=>png.equals(draw(i)));
      if(i===undefined||!goals.includes(goal))return {op:'stop'};
      return click(pairs[i][goals.indexOf(goal)]);
    },
    verify({goal,after}){
      calls.reviews++;
      return goals.includes(goal)&&screens.some(i=>after.equals(draw(i,pairs[i][goals.indexOf(goal)])));
    }
  };
}

async function play(direct){
  // Both passes start with a new surface, agent and empty router.
  let cursor=0,frame,version=0;
  const calls={decisions:0,reviews:0};
  const host={
    context:'pattern-preview',sessionKey:'one-window',reversibleSurface:true,
    capture(){return frame;},
    act(pinned,action){
      assert.equal(pinned,frame);
      assert.equal(version,2*cursor-1);
      const height=click(1).y-click(0).y;
      const row=Math.floor((action.y-click(0).y+height/2)/height);
      assert.ok(row>=0&&row<5);
      // Render the row actually clicked, including a potentially wrong one.
      return frame={version:++version,png:draw(tasks[cursor-1].i,row)};
    }
  };
  const router=createVisionRouter({host,vision:scriptedAgent(calls),review:'agent',measure:true,direct});
  const result=await router.follow({
    scope:'offline-patterns',maxSteps:tasks.length+1,timeoutMs:30000,
    next(){
      if(cursor===tasks.length)return null;
      const {i,goal}=tasks[cursor++];
      frame={version:++version,png:draw(i)};
      // This fixture permits every reversible selection in the reuse pass.
      // A real host must grant each step separately and recheck before input.
      return {goal,notice:{id:'item-'+cursor,version,allowLocal:!direct}};
    }
  });

  console.log(direct?'\n直通 · 每次都由脚本决策':'\n复用 · 允许本地选择，仍由脚本逐次复核');
  for(const [n,step] of result.steps.entries()){
    const {i,goal}=tasks[n],{decisions,reviews}=step.timing;
    const source=step.route==='local'?'本地':step.route==='agent'?'脚本':'停手';
    console.log(`图 ${i+1}  ${goal}  ${source}  决策 ${decisions}  复核 ${reviews}  ${step.status}`);
  }
  const total=router.timing();
  console.log(`完成 ${result.selected} 次，其中本地选择 ${result.localCompleted} 次。脚本调用 ${calls.decisions+calls.reviews} 次（决策 ${calls.decisions}，复核 ${calls.reviews}）。`);
  if(result.status!=='done'||result.pendingHost){
    console.error('已停手并交还宿主检查，未重试。',result.status,result.reason);
    return false;
  }
  assert.equal(result.selected,tasks.length);
  assert.equal(calls.decisions,tasks.length-result.localCompleted);
  assert.equal(calls.reviews,tasks.length);
  assert.deepEqual([total.decisions,total.reviews],[calls.decisions,calls.reviews]);
  for(const {route,timing} of result.steps){
    assert.deepEqual([timing.decisions,timing.reviews,timing.localChecks,timing.outcomeChecks],
      [route==='local'?0:1,1,0,0]);
  }
  assert.ok(direct?result.localCompleted===0:result.localCompleted>0);
  return true;
}

async function main(){
  console.log('离线合成图案，脚本模拟代理。仅核对调用次数，未测真实模型速度。');
  if(!await play(true)||!await play(false))process.exitCode=1;
}
if(require.main===module)main().catch(error=>{
  console.error('离线示例核对失败。',error.message);
  process.exitCode=1;
});
