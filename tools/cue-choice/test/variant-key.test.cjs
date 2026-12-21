'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {variantKey}=require('../variant-key.cjs');
const names=['红色','Blue','紙'];
const slots=[[0,0,3,2],[4,3,3,2],[0,3,3,2]];
const plane=(w,h)=>({width:w,height:h,pixels:Buffer.alloc(3*w*h,29)});
function make(order=[0,1,2],labels=order){
  const current=plane(7,5),cue=plane(7,3);
  const rows=slots.map(([x,y,width,height],i)=>{
    for(let v=0;v<height;v++)for(let u=0;u<width;u++){
      const a=3*((y+v)*current.width+x+u);
      current.pixels.writeUIntBE(100000*(order[i]+1)+v*width+u,a,3);
    }
    return Object.freeze({x,y,width,height,text:names[labels[i]]});
  });
  return Object.freeze({context:'same task',cue,current,rows:Object.freeze(rows)});
}
test('all six permutations of non-square control images and labels survive unordered enumeration',()=>{
  const key=variantKey(make());
  assert.match(key,/^[a-f0-9]{64}$/);
  for(const order of [[0,1,2],[1,0,2],[0,2,1],[1,2,0],[2,0,1],[2,1,0]]){
    const f=make(order),before=Buffer.from(f.current.pixels);
    assert.equal(variantKey(f),key);
    assert.equal(variantKey({...f,rows:[...f.rows].reverse()}),key);
    assert.deepEqual(f.current.pixels,before);
  }
});
test('each cue, control and background byte matters, including gaps, corners and last channels',()=>{
  const f=make(),key=variantKey(f);
  for(const pixels of [f.cue.pixels,f.current.pixels])for(let i=0;i<pixels.length;i++){
    pixels[i]^=1;
    assert.notEqual(variantKey(f),key);
    pixels[i]^=1;
  }
  assert.equal(variantKey(f),key);
  assert.notEqual(variantKey({...f,context:'another goal'}),key);
  assert.notEqual(variantKey({...f,cue:{...f.cue,width:3,height:7}}),key);
  assert.notEqual(variantKey(make([1,0,2],[0,1,2])),key);
  assert.notEqual(variantKey(make([0,1,2],[1,0,2])),key);
  const [a,b,c]=f.rows;
  assert.notEqual(variantKey({...f,rows:[a,{...b,text:'Ｂlue'},c]}),key);
  assert.notEqual(variantKey({...f,rows:[{...a,x:1},b,c]}),key);
});
test('slots with the same area and different aspect cannot exchange content',()=>{
  const a={x:0,y:0,width:2,height:3},b={x:0,y:3,width:3,height:2};
  function two(reverse){
    const f={context:'one',cue:plane(3,1),current:plane(3,5)};
    f.rows=[a,b].map((r,i)=>{
      const id=reverse?1-i:i;
      for(let j=r.y;j<r.y+r.height;j++)f.current.pixels.fill(10+id,j*9,j*9+r.width*3);
      return {...r,text:names[id]};
    });
    return variantKey(f);
  }
  assert.notEqual(two(true),two(false));
});
test('ambiguous names and visually identical controls fail closed, as do invalid boxes or planes',()=>{
  const f=make(),[a,b,c]=f.rows;
  const reject=partial=>assert.throws(()=>variantKey({...f,...partial}),/invalid-variant-key/);
  for(const p of [{text:'Blue'},{text:'Ｂlue'},{text:' '},{x:-1},{width:8},{height:1},{y:3},{x:.1}])
    reject({rows:[{...a,...p},b,c]});
  reject({rows:[a,,c]});
  reject({rows:[a,b,{...c,get x(){throw Error('unexpected getter');}}]});
  reject({context:''});
  reject({current:plane(7,4)});
  reject({cue:plane(2048,2048)});
  reject({cue:{...f.cue,pixels:Buffer.from(new SharedArrayBuffer(63))}});
  reject({current:{...f.current,pixels:f.current.pixels.subarray(1)}});
  reject(make([0,0,2],[0,1,2]));
});
