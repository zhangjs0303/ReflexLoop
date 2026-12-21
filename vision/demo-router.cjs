'use strict';

// node demo-router.cjs [out.html]
// This is a reversible image fixture. It never drives a real desktop,
// starts a model, reads credentials or sends data over the network.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createVisionRouter}=require('./index.cjs');
const {draw,pairs,click}=require('./test/visual-match.test.cjs');

const goals=['匹配上方图案','匹配下方图案'];
const scope='offline-patterns';
const examples=6;

// The surface accepts any of the five rows. It draws what was clicked,
// regardless of which target the caller requested.
function makeSurface(){
  let index,frame,revision=0,selected;
  function paint(row){
    frame={png:draw(index,row),version:++revision};
    return frame;
  }
  const host={
    context:'pattern-list',sessionKey:'one-window',reversibleSurface:true,
    capture(){return frame;},
    act(pinned,action){
      assert.equal(pinned,frame);
      assert.equal(selected,undefined);
      const height=click(1).y-click(0).y;
      const row=Math.floor((action.y-click(0).y+height/2)/height);
      assert.ok(row>=0&&row<5);
      selected=row;
      return paint(row);
    }
  };
  return {
    host,
    present(i){index=i;selected=undefined;return paint().png;},
    selection(){return selected;},
    // This script supplies the first five choices and remains available
    // on the sixth if the router needs help. Its calls are counted below.
    vision:{
      decide({goal,png}){
        assert.ok(goals.includes(goal)&&png.equals(frame.png));
        return click(pairs[index][goals.indexOf(goal)]);
      },
      verify({after}){return selected!==undefined&&after.equals(frame.png);}
    },
    // Check the rendered row against the answer key after either path acts.
    checkOutcome({goal,before,after}){
      return goals.includes(goal)&&before.equals(draw(index))&&
        selected===pairs[index][goals.indexOf(goal)]&&after.equals(draw(index,selected));
    }
  };
}

async function run(){
  const surface=makeSurface();
  const router=createVisionRouter({
    host:surface.host,vision:surface.vision,capacity:2,measure:true,
    verifyLocal:({before,after})=>!before.equals(after),
    checkOutcome:surface.checkOutcome
  });
  const screens=[];
  for(let i=0;i<examples;i++){
    const allowLocal=i===examples-1;
    const original=draw(i),choices=[];
    for(const goal of goals){
      // Restore exactly the same pixels for the other instruction. The
      // application advances its revision, while the router keeps memory.
      assert.ok(surface.present(i).equals(original));
      const result=await router.run({scope,goal,allowLocal});
      assert.equal(result.status,'selected');
      assert.equal(result.route,allowLocal?'local':'agent');
      const {decisions,reviews,localChecks,outcomeChecks}=result.timing;
      assert.deepEqual([decisions,reviews,localChecks,outcomeChecks],
        allowLocal?[0,0,1,1]:[1,1,0,1]);
      choices.push({goal,route:result.route,row:surface.selection()+1,
        after:surface.host.capture().png.toString('base64')});
    }
    assert.notEqual(choices[0].row,choices[1].row);
    screens.push({before:original.toString('base64'),choices});
  }
  const {decisions,localCompleted,outcomeChecks}=router.timing();
  return {screens,decisions,localCompleted,outcomeChecks};
}

function render(record){
  const template=fs.readFileSync(path.join(__dirname,'report','router.html'),'utf8');
  const payload=JSON.stringify(record).replaceAll('<','\\u003c');
  return template.replace('__ROUTER_DATA__',()=>payload);
}
async function main(args){
  if(args.length>1||args.length===1&&!/\.html$/i.test(args[0]))throw Error('usage');
  const record=await run();
  if(args.length)fs.writeFileSync(args[0],render(record),{flag:'wx',mode:0o600});
  console.log('同图双目标 · 离线脚本演示，未调用在线 AI，未做速度比较。');
  console.log('前五张图只观察脚本，第六张图才允许本地操作。');
  for(const [i,screen] of record.screens.entries()){
    const rows=screen.choices.map(c=>c.goal+' → 第 '+c.row+' 行（'+(c.route==='local'?'本地':'脚本')+'）');
    console.log('图 '+(i+1)+'　'+rows.join('　'));
  }
  console.log('脚本决策 '+record.decisions+' 次，本地完成 '+record.localCompleted+
    ' 次，独立核验通过 '+record.outcomeChecks+' 次。');
  if(args.length)console.log('离线回放已写入新文件。');
}
if(require.main===module)main(process.argv.slice(2)).catch(error=>{
  console.error(error.code==='EEXIST'?'文件已存在，请指定新的 HTML 文件。':
    error.message==='usage'?'用法　node demo-router.cjs [out.html]':'离线走查或文件写入失败。');
  process.exitCode=1;
});
module.exports={run,render};
