'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {saveReplay}=require('../src/tile-replay-file.cjs');
const html='<!doctype html><title>三消回放 ../private</title>';
const unsafe={code:'TILE_UNSAFE'};

async function fixture(t){
  const home=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'tile-replay-'));
  t.after(()=>fs.rm(home,{recursive:true,force:true}));
  return {home,dir:path.join(home,'ReflexLoop-Replays')};
}

test('rapid exports create separate private pages with generated sortable names',async t=>{
  const {home,dir}=await fixture(t);
  const pages=Array.from({length:8},(_,i)=>html+'<p>'+i+'</p>');
  const names=await Promise.all(pages.map(page=>saveReplay(home,page)));
  assert.deepEqual(await fs.readdir(home),['ReflexLoop-Replays']);
  assert.equal((await fs.stat(dir)).mode&0o777,0o700);
  assert.equal(new Set(names).size,pages.length);
  assert.deepEqual((await fs.readdir(dir)).sort(),[...names].sort());
  for(const [i,name] of names.entries()){
    assert.match(name,/^ReflexLoop-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z-[a-f0-9]{16}\.html$/);
    const file=path.join(dir,name),st=await fs.lstat(file);
    assert.ok(st.isFile()&&st.nlink===1);
    assert.equal(st.mode&0o777,0o600);
    assert.equal(await fs.readFile(file,'utf8'),pages[i]);
  }
});

test('a competing create at publication survives and staging is cleaned up',async t=>{
  const {home,dir}=await fixture(t),link=fs.link;
  const old=await saveReplay(home,html);
  let competing;
  t.mock.method(fs,'link',async(tmp,dest)=>{
    competing=dest;
    await fs.writeFile(dest,'keep',{flag:'wx'});
    return link(tmp,dest);
  });
  await assert.rejects(saveReplay(home,'<p>new</p>'),{code:'EEXIST'});
  assert.equal(await fs.readFile(competing,'utf8'),'keep');
  assert.equal(await fs.readFile(path.join(dir,old),'utf8'),html);
  assert.deepEqual((await fs.readdir(dir)).sort(),[old,path.basename(competing)].sort());
});

test('unsafe roots and malformed input are rejected before creating any directory',async t=>{
  const {home}=await fixture(t);
  for(const root of ['relative',home+'/../'+path.basename(home),home+'/'])
    await assert.rejects(saveReplay(root,html),unsafe);
  for(const data of ['',null,Buffer.from(html)])await assert.rejects(saveReplay(home,data),TypeError);
  await fs.chmod(home,0o720);
  await assert.rejects(saveReplay(home,html),unsafe);
  assert.deepEqual(await fs.readdir(home),[]);
});

test('symlinks, occupied paths and writable replay directories are left alone',async t=>{
  const {home,dir}=await fixture(t);
  const other=path.join(home,'other');
  await fs.mkdir(other,{mode:0o700});
  await fs.symlink(other,dir);
  await assert.rejects(saveReplay(home,html),unsafe);
  await assert.rejects(saveReplay(dir,html),unsafe);
  assert.deepEqual(await fs.readdir(other),[]);
  await fs.unlink(dir);
  await fs.writeFile(dir,'keep',{flag:'wx'});
  await assert.rejects(saveReplay(home,html),unsafe);
  assert.equal(await fs.readFile(dir,'utf8'),'keep');
  await fs.unlink(dir);
  await fs.mkdir(dir);
  await fs.chmod(dir,0o707);
  await assert.rejects(saveReplay(home,html),unsafe);
  assert.deepEqual(await fs.readdir(dir),[]);
});

test('a directory belonging to a different user blocks export',async t=>{
  const {home,dir}=await fixture(t),lstat=fs.lstat;
  await fs.mkdir(dir,{mode:0o700});
  t.mock.method(fs,'lstat',async target=>{
    const st=await lstat(target);
    if(target===dir)st.uid+=1;
    return st;
  });
  await assert.rejects(saveReplay(home,html),unsafe);
  assert.deepEqual(await fs.readdir(dir),[]);
});
