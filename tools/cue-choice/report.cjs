'use strict';
// Convert this example's eight original Canvas receipts to an offline viewer.
// All checks run before opening the exclusive output file.
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const assert=require('node:assert/strict');
const {rgbPlane,encodePlane}=require('./sdk.cjs');
const hash=b=>createHash('sha256').update(b).digest('hex');

function diagram(input){
  assert.equal(input?.steps?.length,8);
  const pictures=[],ids=new Map();
  function frame(text){
    assert.equal(typeof text,'string');
    assert.ok(text.length<65536);
    const img=Buffer.from(text,'base64');
    assert.equal(text,img.toString('base64'));
    const rgb=rgbPlane(img);
    assert.deepEqual([rgb.width,rgb.height],[224,288]);
    const clean=encodePlane(rgb).png.toString('base64');
    if(!ids.has(clean)){ids.set(clean,pictures.length);pictures.push(clean);}
    return {id:ids.get(clean),pixels:rgb.pixels};
  }
  const steps=input.steps.map((s,i)=>{
    assert.equal(s.route,i<4?'agent':'local');
    assert.equal(s.shadowAccepted,i===2||i===3);
    assert.deepEqual([s.index,s.trusted,s.status,s.decisions,s.checks],
      [i+1,true,'selected',Number(s.route==='agent'),1]);
    assert.ok(Number.isSafeInteger(s.row)&&s.row>0&&s.row<=5);
    const y=72+48*(s.row-1);
    assert.deepEqual(s.action,{op:'click',x:112,y});
    const a=frame(s.cue),b=frame(s.before),c=frame(s.after);
    // Independent of teacher output, compare all five glyphs at full resolution.
    assert.ok(b.pixels.subarray(0,3*224*48).equals(c.pixels.subarray(0,3*224*48)));
    const match=[];
    for(let j=0;j<5;j++){
      let equal=true;
      for(let r=0;r<18;r++){
        const h=3*(224*(54+r)+128),k=3*(224*(63+48*j+r)+20);
        // Alternate rows have different flat backgrounds. Match black
        // ink exactly and ignore the particular shade of light paper.
        for(let t=0;t<90;t+=3)if((a.pixels[h+t]===0)!==(b.pixels[k+t]===0))equal=false;
      }
      if(equal)match.push(j+1);
      const start=3*224*(48+48*j),end=start+3*224*48;
      assert.equal(b.pixels.subarray(start,end).equals(c.pixels.subarray(start,end)),j+1!==s.row);
      assert.equal(c.pixels.readUIntBE(3*(224*(72+j*48)+180),3)===0x16469d,j+1===s.row);
    }
    assert.deepEqual(match,[s.row]);
    return {n:i+1,row:s.row,y,route:s.route,shadow:s.shadowAccepted,a:a.id,b:b.id,c:c.id};
  });
  const [u,v]=input.steps.slice(5,7);
  assert.equal(u.before,v.before);
  assert.notEqual(u.cue,v.cue);
  assert.deepEqual([u.row,v.row],[1,4]);
  assert.equal(steps[5].route,'local');assert.equal(steps[6].route,'local');
  const local=steps.filter(s=>s.route==='local').length;
  assert.deepEqual(input.totals,{completed:8,localCompleted:local,decisions:8-local,checks:8});
  assert.ok(steps.slice(0,4).filter(s=>s.shadow).length===2&&steps.slice(4).every(s=>s.route==='local'));
  const template=fs.readFileSync(path.join(__dirname,'templates','trace.html'),'utf8').replace(/\r\n/g,'\n');
  const body=template.replace('__RECORD__',()=>JSON.stringify({steps,pictures,identity:hash(Buffer.from(u.before,'base64'))}));
  const script=body.match(/<script>([\s\S]+?)<\/script>/)[1];
  return body.replace('__DIGEST__',createHash('sha256').update(script).digest('base64'));
}
if(require.main===module){
  const [input,out,...rest]=process.argv.slice(2);
  if(rest.length||!input?.endsWith('.json')||!out?.endsWith('.html'))throw Error('node report.cjs INPUT.json NEW.html');
  const result=diagram(JSON.parse(fs.readFileSync(input,'utf8')));
  fs.writeFileSync(out,result,{flag:'wx',mode:0o600});
}
module.exports={diagram};
