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
  [0,[7,1,4,6]], [0,[2,4,1,6]], [1,[21,8,15]],
  [2,[27,30,9,11]], [2,[30,27,9,11],late]
];
async function practice({pixels=false,screen=false,parallelViews=false,observe=false,arrivalMs=0,log=()=>{}}={}){
  const {openSettings,defaults}=require('./settings-fixture.cjs');
  assert.ok(Number.isSafeInteger(arrivalMs)&&arrivalMs>=0&&arrivalMs<=2000);
  assert.ok(!observe||screen&&parallelViews);
  const app=await openSettings();
  let reader,tableOCR,sheet,pilot,habit,revision=0,decisions=0,reads=0,approvals=0;
  const entries=[];
  let watching=false;
  let sourceOCR=0,destinationOCR=0;
  function measured(worker,source){
    if(!worker)return;
    return async(...args)=>{
      const at=performance.now();
      try{return await worker(...args);}
      finally{
        const duration=performance.now()-at;
        if(source)sourceOCR+=duration;else destinationOCR+=duration;
      }
    };
  }
  try{
    if(screen){
      sheet=await require('./row-sheet.cjs').openSheet(app.page.context().browser());
      tableOCR=require('./macos/ocr-worker.cjs').createMacOCRWorker({language:'en-US'});
    }
    if(pixels||screen)reader=require('./macos/ocr-worker.cjs').createMacOCRWorker();
    pilot=app.connect({learnFromPeers:true,edgeTolerance:true,pixelOCR:measured(reader,false),
      readState:q=>{reads++;return app.nativeReader(q);}});
    let allowed,observed;
    const attach=screen?require('./screen-rows.cjs').createScreenRows:createRowHabit;
    habit=attach({pilot,revision:()=>revision,
      ...(screen?{capture:sheet.capture,recognize:measured(tableOCR,true),columns:['Service','Date'],reuseCells:true,parallelViews}:{}),
      decide({instruction,rows}){
        decisions++;
        const sorted=[...rows].sort((a,b)=>Object.values(a.values)[0].localeCompare(Object.values(b.values)[0]));
        return (instruction===early?sorted[0]:sorted.at(-1)).text;
      },
      approve(task,goal){
        observed=task.rows;
        // Authorization only. There is no answer key in the input path.
        approvals++;
        return goal.on&&allowed.has(goal.text);
      }});
    for(const [index,days,instruction=early] of tasks){
      const entering=(await app.read()).index!==index;
      if(entering)await app.show(index);
      observed=undefined;
      const rows=defaults[index].map(([text],i)=>({text,values:{date:'2026-01-'+String(days[i]).padStart(2,'0')}}));
      const before=await app.read(),d=decisions,n=reads;
      allowed=new Set(before.rows.filter(r=>r.available).map(r=>r.text));
      if(screen)await sheet.show(rows);
      const visible=performance.now();
      if(entering&&observe){
        watching=true;
        habit.beginVisit({readLayout:true}); // No table, task or requested destination is passed.
      }
      // Explicitly simulated arrival. Never delay by default. Include this
      // interval in the visible-to-finish total on BOTH scheduling paths.
      if(entering&&arrivalMs)await new Promise(done=>setTimeout(done,arrivalMs));
      sourceOCR=destinationOCR=0;
      revision++;
      const submitted=performance.now();
      watching=false;
      const result=await habit.run({...(screen?{instruction,on:true}:{task:{revision,instruction,on:true,rows}}),
        allowLocal:true,reuseChoice:true});
      const completed=performance.now();
      const after=await app.read(),events=after.events.slice(before.events.length);
      const wanted=days.indexOf((instruction===early?Math.min:Math.max)(...days));
      const expected=before.rows[wanted].on?'already':'changed';
      const sourceCorrect=!!observed&&observed.length===rows.length&&rows.every((r,i)=>
        observed[i].text===r.text&&Object.values(observed[i].values)[0]===r.values.date);
      const correct=sourceCorrect&&result.status===expected&&events.length===Number(expected==='changed')&&
        events.every(e=>e.trusted&&e.text===rows[wanted].text)&&
        after.rows.every((r,i)=>r.on===(i===wanted||before.rows[i].on));
      const entry={panel:'ABC'[index],days,expectedLabel:rows[wanted].text,instruction,
        ...(entering&&parallelViews?{arrivalMs,observing:observe,beforeRequestMs:submitted-visible,
          fromVisibleMs:completed-visible,leadIn:result.leadIn}:{}),
        sourceCorrect,sourceOCR,destinationOCR,timing:result.timing,watch:result.watch,dispatch:result.dispatch,
        sheet:result.sheet,wallMs:result.wallMs,choice:result.choice,route:result.route,status:result.status,decisions:decisions-d,
        reads:reads-n,clicks:events.length,correct,reason:result.reason};
      entries.push(entry);log(entry);
      assert.ok(correct,JSON.stringify(entry));
    }
    return {entries,decisions,reads,approvals};
  }finally{
    try{if(watching)await habit.cancelVisit();habit?.close();pilot?.close();}finally{try{await Promise.all([reader?.close(),tableOCR?.close()]);}finally{await app.close();}}
  }
}
if(require.main===module){
  const args=process.argv.slice(2);
  const trace=args.at(-1)==='--trace';
  if(trace)args.pop();
  const delayed=args[1]==='--arrival-ms';
  const observe=args[0]==='--observe',parallelViews=observe||args[0]==='--parallel';
  const arrivalMs=delayed?Number(args[2]):0;
  if(delayed){
    assert.ok(args.length===3&&parallelViews&&/^\d+$/.test(args[2]));
    args.splice(1,2);
  }
  assert.ok(!args.length||args.length===1&&['--pixels','--screen','--parallel','--observe'].includes(args[0]));
  if(!trace&&parallelViews)console.log('Simulated request delay on B and C entry:',arrivalMs,'ms | total includes delay');
  if(!trace)console.log('Offline Chromium | scripted planner + native state reader | scope check before input | date scoring after execution');
  if(!trace)console.log('view  dates (day)  target  choose  switch  remaining rules   checks  result');
  practice({pixels:!!args.length,screen:parallelViews||args[0]==='--screen',parallelViews,observe,arrivalMs,log:trace?undefined:r=>console.log(
    r.panel,'   ',r.days.join(',').padEnd(11),r.expectedLabel.padEnd(7),
    (r.choice?.source??'-').padEnd(7),r.route.padEnd(7),String(r.choice?.candidates??'-').padEnd(17),
    r.choice?.shadows??'-','     ',r.status,r.correct?'OK':'FAIL',r.instruction===late?'latest':'earliest',
    ...(r.sheet?['source',r.sheet.ocr?'OCR':'cache',r.sheet.hits+'/'+r.sheet.cells,'wall',Math.round(r.wallMs)+'ms']:[]),
    ...(r.fromVisibleMs?['total',Math.round(r.fromVisibleMs)+'ms','prior',r.watch?.earlierSamples||0,
      'live',r.watch?.liveSamples??r.watch?.samples]:[]))})
    .then(result=>{
      const {decisions,reads,approvals}=result;
      console.log(trace?JSON.stringify(result):{decisions,reads,approvals});
    })
    .catch(e=>{console.error(e.message);process.exitCode=1;});
}
module.exports={practice};
