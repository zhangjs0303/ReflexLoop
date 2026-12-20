'use strict';
// Offline verifier for the included A integration recording. No import
// from the agent, game, practice runner, model client or renderer.
const fs=require('node:fs'),path=require('node:path');
const {createHash}=require('node:crypto');
const assert=require('node:assert/strict');
const {PNG}=require('pngjs');
const {shapeClass,verifyUse}=require('../visual-transfer/audit.cjs');
const {VIEWS,EMPTY,streams,reference,inspectImage,result,observe,expand}=
  require('../visual-transfer/continuous/audit.cjs');
const root=path.join(__dirname,'assist-demo');
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const emptyPrompt='d3bb939bcf26836ef4b30f0617b5043b76cb50af63473e9a8432168f0ad25851';
function load(){
  const read=file=>fs.readFileSync(path.join(root,file),'utf8');
  return {html:read('replay.html'),model:JSON.parse(read('model.json')),summary:JSON.parse(read('result.json'))};
}
function pick(board,bank){
  const tile=([r,c])=>board[r-1]?.[c-1];
  for(const [i,offsets] of bank.expanded.entries()){
    for(let row=1;row<=board.length;row++)for(let col=1;col<=board.length;col++){
      const g=[row,col],at=([dr,dc])=>tile([row+dr,col+dc]);
      const d=at(offsets.d);
      if(d===undefined||d===tile(g)||d!==at(offsets.p)||d!==at(offsets.q))continue;
      return {index:Math.floor(i/8)+1,pattern:{g,...offsets}};
    }
  }
  return null;
}
function check({html,model,summary}){
  assert.equal(summary.replaySha,digest(html),'replay digest');
  const {entries,images}=JSON.parse(html.match(/<script id="journal" type="application\/json">([^<]+)<\/script>/)[1]);
  const frame=id=>Buffer.from(images[id],'base64');
  assert.equal(entries.length,10);assert.equal(summary.calls,1);
  assert.equal(summary.verifiedImage,true);assert.equal(model.model,summary.model);
  assert.equal(model.model,'deepseek-flash');assert.equal(model.version,summary.version);
  assert.equal(model.tool,'read_image');assert.equal(model.imageRead,true);
  assert.equal(model.promptSha,emptyPrompt);
  const initial=frame(entries[0].before),png=PNG.sync.read(initial);
  assert.equal(digest(PNG.sync.write(png,{colorType:2,inputColorType:6})),model.imageSha,'first model image');
  const view=VIEWS.A,rng=streams(view),verify=reference(initial,view);
  let board=rng.deal(),bank=expand([]),blocks=0,primary=0;
  inspectImage(initial,view,board,0xdddddd,null,verify);
  const learned=new Map(),used=[];
  for(const [i,row] of entries.entries()){
    assert.equal(row.board,'A');assert.equal(row.round,1);assert.equal(row.status,'ok');
    assert.equal(row.known,learned.size);assert.equal(row.trace.mode,'assist');
    assert.equal(row.source,i?'local':'model');
    if(i)assert.equal(row.before,entries[i-1].after,'unexpected new input');
    const hit=pick(board,bank);
    if(i)assert(hit,'no learned match');
    else assert.deepEqual(row.action,model.action,'model action');
    verifyUse({mh:bank.hash,arm:'skill',source:row.source,pattern:hit?.pattern,action:row.action},board,bank);
    assert.equal(row.trace.hit,hit?.index??null);assert.equal(row.trace.checked,hit?.index??0);
    if(hit)used.push(hit.index);
    const clicks=[row.action.slice(0,2),row.action.slice(2)];
    const {clears,after}=result(board,clicks,rng);
    assert(clears.length);
    const count=pic=>pic.flat().filter(c=>c===EMPTY).length;
    assert.equal(row.cleared,clears.reduce((n,pic)=>n+count(pic),0),'cascade count');
    blocks+=row.cleared;primary+=count(clears[0]);
    inspectImage(frame(row.first),view,clears[0],0xd6ff3e,null,verify);
    inspectImage(frame(row.after),view,after,0x44eecc,null,verify);
    if(!i){
      for(const lesson of observe(board,clears[0],clicks,view.seed)){
        const kind=shapeClass(lesson);if(!learned.has(kind))learned.set(kind,lesson);
      }
      bank=expand([...learned.values()]);
    }
    assert.equal(row.added,i?0:learned.size);
    board=after;
  }
  assert.deepEqual([summary.ok,summary.local,summary.attempts,summary.known,summary.last],
    [entries.length,used.length,entries.length,learned.size,'ok']);
  return {verifiedFrames:1+2*entries.length,model:entries[0].action,used,blocks,primary};
}
if(require.main===module)console.log(JSON.stringify(check(load())));
module.exports={check,load};
