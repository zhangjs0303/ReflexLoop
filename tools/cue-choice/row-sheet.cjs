'use strict';
// Isolated read-only page for the offline demo. Data is drawn into Canvas.
// The input adapter gets PNG bytes. No table DOM, renderer or record IDs.
const markup='<!doctype html><style>body{margin:0}canvas{display:block}</style><canvas width="840" height="520"></canvas>';
const draw=cells=>{
  const ctx=document.querySelector('canvas').getContext('2d');
  ctx.fillStyle='#fff';ctx.fillRect(0,0,840,520);
  ctx.fillStyle='#111';
  ctx.font='bold 40px Arial';
  cells.forEach(([a,b],i)=>{
    ctx.fillText(a,60,80+94*i);ctx.fillText(b,410,80+94*i);
  });
};
async function openSheet(browser){
  const page=await browser.newPage({offline:true,deviceScaleFactor:1,serviceWorkers:'block'});
  await page.route('**/*',r=>r.abort());
  await page.setViewportSize({width:840,height:520});
  await page.setContent(markup);
  async function show(rows){
    const cells=[['Service','Date'],...rows.map(r=>[r.text,r.values.date])];
    await page.evaluate(draw,cells);
  }
  return {show,capture:()=>page.screenshot({type:'png',scale:'css',caret:'initial'}),close:()=>page.close()};
}
module.exports={openSheet};
if(require.main===module)process.stdout.write(JSON.stringify({markup,draw:draw.toString()}));
