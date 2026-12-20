'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {choices,remember,decide,allow}=require('../src/row-exceptions.js');
const cell=(field,value)=>({field,value});
const sample={
  headers:['订单号','城市','品名','数量'],
  rows:[['A','','升降桌','3'],['B','','脚轮','3'],['C','','升降桌','4'],['D','','脚轮','4']]
};
const candidates=()=>choices(sample,0,'订单号','城市');

test('only other visible fields become explanations, in header order and with original spelling',()=>{
  const table={
    headers:['标题','ID','备注','文字','数量','地区','另项','空白','隐藏','格式'],
    rows:[['含\t分隔','0001','\n','备注\n原文','003','上海',' 双侧 ','　','\u200b','A\u200d']]
  };
  const options=choices(table,0,'ID','地区');
  assert.deepEqual(options,[cell('标题','含\t分隔'),cell('文字','备注\n原文'),cell('数量','003'),cell('另项',' 双侧 ')]);
  assert(Object.isFrozen(options)&&options.every(Object.isFrozen));
  const empty=choices({headers:['组','列'],rows:[['1','甲']]},0,'组','列');
  assert.deepEqual(empty,[]);assert(Object.isFrozen(empty));
  assert.throws(()=>remember([],empty));
  assert.throws(()=>remember([],options,'地区'));
  assert.throws(()=>choices(table,0,'ID','ID'));
  assert.throws(()=>choices(table,0,'不存在','地区'));
});

test('uncertain rows with one shared field are held until confirmed, without forgetting the original exception',()=>{
  const first=remember([],candidates());
  const out=rules=>sample.rows.map((_,i)=>decide(rules,sample,i));
  assert.deepEqual(out(first),['exclude','uncertain','uncertain','pass']);
  const next=allow(first,sample,1);
  assert.deepEqual(next,[[cell('品名','升降桌')]]);
  assert.deepEqual(next,remember([],candidates(),'品名'));
  assert.deepEqual(out(next),['exclude','pass','exclude','pass']);
  assert.deepEqual(out(first),['exclude','uncertain','uncertain','pass']);
  assert.throws(()=>allow(first,sample,0));assert.throws(()=>allow(first,sample,3));
  for(const o of [first,first[0],first[0][0],next,next[0],next[0][0]])assert(Object.isFrozen(o));
  const swapped={
    headers:['品名','数量','城市','订单号'],
    rows:[['升降桌','7','','新单'],['升降桌 ','3','','A'],['升降桌','３','','C']]
  };
  assert.equal(decide(next,swapped,0),'exclude');
  assert.equal(decide(next,swapped,1),'pass');
  assert.equal(decide(remember([],candidates(),'数量'),swapped,2),'pass');
});

test('corrections are independent, a full match dominates partial matches in either order',()=>{
  const a=remember([],candidates());
  const b=remember(a,[cell('数量','3'),cell('品名','脚轮')]);
  assert.equal(decide(b,sample,1),'exclude');
  assert.equal(decide([...b].reverse(),sample,1),'exclude');
  assert.throws(()=>allow(b,sample,1));
  const custom={headers:sample.headers,rows:[['Z','','灯罩','3']]};
  const remaining=allow(b,custom,0);
  assert.deepEqual(remaining,[[cell('品名','升降桌')],[cell('品名','脚轮')]]);
  assert.equal(decide(remaining,custom,0),'pass');
  for(const id of [0,1])assert.equal(decide(remaining,sample,id),'exclude');
  // Different groups can converge onto the same surviving literal.
  const c=remember(a,candidates(),'品名');
  assert.deepEqual(allow(c,sample,1),[[cell('品名','升降桌')],[cell('品名','升降桌')]]);
});

test('duplicates do not use budget, inputs are snapshots and no other rows are accessed',()=>{
  const row=[cell('序号','1'),cell('__proto__','甲')];
  let rules=remember([],row);
  assert.strictEqual(remember(rules,row.slice().reverse()),rules);
  row[0].value='改了';assert.equal(rules[0][0].value,'1');
  const raw=structuredClone(rules),copy=remember(raw,[cell('序号','2')]);
  raw[0][0].value='changed';assert.equal(copy[0][0].value,'1');
  for(let i=2;i<=32;i++)rules=remember(rules,[cell('序号',String(i))]);
  assert.equal(rules.length,32);
  assert.strictEqual(remember(rules,[cell('序号','2')]),rules);
  assert.throws(()=>remember(rules,[cell('序号','33')]));
  const table={headers:['组','列','序号','__proto__'],rows:Array(500)};
  let calls=0;
  Object.defineProperty(table.rows,'0',{get(){calls++;throw Error()}});
  table.rows[499]=['A','','1','甲'];
  assert.equal(decide(rules,table,499),'exclude');
  assert.deepEqual(choices(table,499,'组','列'),[cell('序号','1'),cell('__proto__','甲')]);
  assert.equal(calls,0);
});

test('bad input, missing field and accessor properties cannot silently permit a copy',()=>{
  const rules=remember([],candidates());
  for(const to of [-1,4,null,'0',.5])assert.throws(()=>decide(rules,sample,to));
  assert.throws(()=>decide(rules,{headers:['组','列'],rows:[['1','']]},0));
  assert.throws(()=>decide(rules,{headers:['组','组'],rows:[['1','']]},0));
  let reads=0;
  for(const list of [[null],[],Array(1),[cell('品名',' ')],[cell('a','0'),cell('a','1')],
       [{field:'名称',get value(){reads++;return '甲'}}],[{...cell('甲','乙'),private:'x'}]]){
    assert.throws(()=>remember([],list));assert.throws(()=>decide([list],sample,0));
  }
  assert.equal(reads,0);
});

// Reference semantics: enumerate each possible assignment of exactly one
// explanation to each correction. Each world independently accepts/vetoes
// future rows. A confirmation eliminates entire inconsistent worlds.
test('independent enumeration agrees before and after every admissible confirmation',()=>{
  const names=['a','b','c'];
  const table={headers:names,rows:Array.from({length:8},(_,i)=>names.map((_,j)=>String((i>>j)&1)))};
  const candidates=[];
  for(let i=1;i<27;i++){
    const g=[];
    for(let j=0;j<3;j++){
      const token=Math.floor(i/3**j)%3;
      if(token)g.push(cell(names[j],String(token-1)));
    }
    candidates.push(g);
  }
  function permits(world,row){
    return !world.some(({field,value})=>table.rows[row][names.indexOf(field)]===value);
  }
  function verdict(worlds,row){
    const count=worlds.filter(w=>permits(w,row)).length;
    return count===0?'exclude':count===worlds.length?'pass':'uncertain';
  }
  for(const a of candidates)for(const b of candidates){
    const rules=remember(remember([],a),b);
    const worlds=rules.reduce((current,group)=>current.flatMap(w=>group.map(item=>w.concat(item))),[[]]);
    for(let row=0;row<8;row++){
      const state=verdict(worlds,row);
      assert.equal(decide(rules,table,row),state);
      if(state!=='uncertain')continue;
      const learned=allow(rules,table,row),remaining=worlds.filter(w=>permits(w,row));
      for(let i=0;i<8;i++)assert.equal(decide(learned,table,i),verdict(remaining,i));
    }
  }
});
