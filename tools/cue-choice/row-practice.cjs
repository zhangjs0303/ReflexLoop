'use strict';
// Isolated CLI. The task owner, teacher, verifier and outcome log are
// separate from the two learners. No external model or system mouse.
const {createRowHabit}=require('./row-habit.cjs');
const assert=require('node:assert/strict');
const early='Enable the preview with the earliest scheduled date';
const late='Enable the preview with the latest scheduled date';
// These are input records. No selected label, action, index or state.
const tasks=[
  [0,[1,2,3,4]], [0,[2,5,6,7]], [0,[5,4,3,1]],
  [0,[7,1,4,6]], [0,[2,4,1,6]], [1,[7,3,4]],
  [2,[4,5,1,2]], [2,[7,6,2,3],late]
];
async function practice({pixels=false,log=()=>{}}={}){
  const {openSettings,defaults}=require('./settings-fixture.cjs');
  const app=await openSettings();
  let reader,pilot,habit,revision=0,decisions=0,reads=0,approvals=0;
  const entries=[];
  try{
    if(pixels)reader=require('./macos/ocr-worker.cjs').createMacOCRWorker();
    pilot=app.connect({learnFromPeers:true,edgeTolerance:true,pixelOCR:reader,
      readState:q=>{reads++;return app.nativeReader(q);}});
    let allowed;
    habit=createRowHabit({pilot,revision:()=>revision,
      decide({instruction,rows}){
        decisions++;
        const sorted=[...rows].sort((a,b)=>a.values.date.localeCompare(b.values.date));
        return (instruction===early?sorted[0]:sorted.at(-1)).text;
      },
      approve(_task,goal){
        // Authorization only. There is no answer key in the input path.
        approvals++;
        return goal.on&&allowed.has(goal.text);
      }});
    for(const [index,days,instruction=early] of tasks){
      if((await app.read()).index!==index)await app.show(index);
      const rows=defaults[index].map(([text],i)=>({text,values:{date:'2026-01-0'+days[i]}}));
      const before=await app.read(),d=decisions,n=reads;
      allowed=new Set(before.rows.filter(r=>r.available).map(r=>r.text));
      const result=await habit.run({task:{revision:++revision,instruction,on:true,rows},
        allowLocal:true,reuseChoice:true});
      const after=await app.read(),events=after.events.slice(before.events.length);
      const wanted=days.indexOf((instruction===early?Math.min:Math.max)(...days));
      const expected=before.rows[wanted].on?'already':'changed';
      const correct=result.status===expected&&events.length===Number(expected==='changed')&&
        events.every(e=>e.trusted&&e.text===rows[wanted].text)&&
        after.rows.every((r,i)=>r.on===(i===wanted||before.rows[i].on));
      const entry={panel:'ABC'[index],days,expectedLabel:rows[wanted].text,instruction,
        choice:result.choice,route:result.route,status:result.status,decisions:decisions-d,
        reads:reads-n,clicks:events.length,correct,reason:result.reason};
      entries.push(entry);log(entry);
      assert.ok(correct,JSON.stringify(entry));
    }
    return {entries,decisions,reads,approvals};
  }finally{
    try{habit?.close();pilot?.close();}finally{try{await reader?.close();}finally{await app.close();}}
  }
}
if(require.main===module){
  const args=process.argv.slice(2);
  assert.ok(!args.length||args.length===1&&args[0]==='--pixels');
  console.log('Offline Chromium | scripted planner + native state reader | scope check before input | date scoring after execution');
  console.log('view  dates (day)  target  choose  switch  remaining rules   checks  result');
  practice({pixels:!!args.length,log:r=>console.log(
    r.panel,'   ',r.days.join(',').padEnd(11),r.expectedLabel.padEnd(7),
    r.choice.source.padEnd(7),r.route.padEnd(7),String(r.choice.candidates).padEnd(17),
    r.choice.shadows,'     ',r.status,r.correct?'OK':'FAIL',r.instruction===late?'latest':'earliest')})
    .then(({decisions,reads,approvals})=>console.log({decisions,reads,approvals}))
    .catch(e=>{console.error(e.message);process.exitCode=1;});
}
module.exports={practice};
