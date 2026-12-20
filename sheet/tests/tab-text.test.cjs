'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {parse, serialize} = require('../src/tab-text.js');
const header = '标识\t备注\n';
const pair = v => ({headers:['标识','备注'],rows:[['001',v]]});

test('preserve identifiers, quoted tabs, spaces, doubled quotes, embedded line breaks and empty final cells', () => {
  const text = '\ufeff标识\t"备\t注"\t数量\r\n001\t"她说""你好""\r\n下行"\t0\r\n' +
    ' 0007 \t"含有\t制表符"\t\r\n尾行\t"独立\r回车\n换行"\t-0.50';
  const table = {
    headers:['标识','备\t注','数量'],
    rows:[['001','她说"你好"\r\n下行','0'],[' 0007 ','含有\t制表符',''],['尾行','独立\r回车\n换行','-0.50']]
  };
  assert.deepEqual(parse(text),table);
  assert.deepEqual(parse(serialize(table)),table);
  assert.equal(serialize(pair('甲" 乙')),header+'001\t"甲"" 乙"');
  assert.equal(serialize(pair('')),header+'001\t');
  assert.deepEqual(parse(header+'\t\r甲\t乙\r'),{headers:pair('').headers,rows:[['',''],['甲','乙']]});
  assert.deepEqual(parse(header+'001\t""""\n'),pair('"'));
});

test('reject empty tables, malformed quoting, invalid widths, blank or ambiguous headers', () => {
  for (const text of [
    '', '\ufeff', 'x\n1', 'x\ty', 'x\ty\n', 'x\ty\n\t', 'x\ty\n\t  ',
    '\ty\nx\ty', '甲\t  \na\tb', '\u200b\t乙\na\tb', '甲\t 甲 \nx\ty',
    'a\tａ\n1\t2', 'a\ta\u200d\n1\t2', 'a\tb\n1', 'a\tb\n1\t2\t',
    header+'1\t2\n\n', header+'1\t"abc', header+'a"b\t1', header+'1\t"abc"X',
    header+'1\t"a"""b"', header+'1\t"""', header+'1\t"ok" \t'
  ]) assert.throws(()=>parse(text),TypeError);
  for (const value of [null,undefined,42,[],new String(header+'a\tb')])
    assert.throws(()=>parse(value),TypeError);
});

test('static text and normal negative numbers are preserved, risky prefixes rejected both ways', () => {
  for (const v of ['-0', ' -12.50 ', '-.20','-3e-2', '分类-A', 'a@b.com', 'A+B', 'sum=3', '🤝', '0']) {
    assert.deepEqual(parse(serialize(pair(v))),pair(v));
  }
  for (const v of ['=SUM(1,2)', ' +12', '@x', '  -2+3', '--1', '-1/2','-1e-2:2',
    '\u200b@abc', '\u3000＝值', '＋命令', '－命令', '＠内容', '\u00a0=x', 'a\t=1', 'a\r\n+1']) {
    assert.throws(()=>parse(header+'001\t"'+v+'"'),/静态/);
    assert.throws(()=>serialize(pair(v)),/静态/);
  }
  assert.throws(()=>parse('=表头\tB\n1\t2'),/静态/);
  for (const c of ['\x00','\x0b','\x0c','\x7f','\x9f','\u200e','\u202e','\ufeff','\ud800','\udfff']) {
    assert.throws(()=>parse(header+'001\tab'+c+'c'),TypeError);
    assert.throws(()=>serialize(pair('ab'+c+'c')),TypeError);
  }
});

test('edits cannot export sparse, non-string or accessor-backed cells', () => {
  let touched = false;
  const accessor = pair('b');
  Object.defineProperty(accessor.rows[0],1,{ get() { touched=true;return 'b'; }});
  const missing = pair('b');
  delete missing.rows[0][1];
  for (const table of [null,{},accessor,missing,pair(0),pair(false),pair(null),pair({}),
    {headers:['x','y'],rows:[['a']]},{headers:['x','x'],rows:[['a','b']]},
    {headers:['x','y'],rows:new Array(1)}]) {
    assert.throws(()=>serialize(table),TypeError);
  }
  assert.equal(touched,false);
});

test('enforce dimensional and UTF-8 limits including output quoting', () => {
  const large = {headers:Array.from({length:32},(_,i)=>'c'+i),rows:Array.from({length:500},()=>Array(32).fill('1'))};
  assert.deepEqual(parse(serialize(large)),large);
  assert.throws(()=>parse('a\tb\n'+'1\t2\n'.repeat(501)),/500/);
  assert.throws(()=>serialize({...large,rows:[...large.rows,large.rows[0]]}),/500/);
  assert.throws(()=>parse(large.headers.join('\t')+'\textra\n1\t2'),/32/);
  assert.throws(()=>serialize({...large,headers:[...large.headers,'extra']}),/32/);
  const prefix=header+'001\t', budget=1024*1024-Buffer.byteLength(prefix);
  const data='甲'.repeat(Math.floor(budget/3))+'0'.repeat(budget%3);
  assert.equal(Buffer.byteLength(serialize(pair(data))),1024*1024);
  assert.deepEqual(parse(prefix+data),pair(data));
  assert.throws(()=>parse('\ufeff'+prefix+data),/1 MiB/);
  assert.throws(()=>serialize(pair(data+'x')),/1 MiB/);
  assert.throws(()=>serialize(pair(data.slice(0,-1)+'"')),/1 MiB/);
});

test('the browser build runs with no Node or network facilities', () => {
  const sandbox=vm.createContext(Object.create(null));
  vm.runInContext(fs.readFileSync(require.resolve('../src/tab-text.js'),'utf8'),sandbox);
  const text=header+'001\t甲';
  assert.equal(sandbox.TabText.serialize(sandbox.TabText.parse(text)),text);
  assert.ok(Object.isFrozen(sandbox.TabText));
});
