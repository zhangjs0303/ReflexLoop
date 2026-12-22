'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const os=require('node:os'),fs=require('node:fs'),path=require('node:path');
const {openJournalVault}=require('../sdk.cjs');
const {withSwitchStartup,checkout}=require('../switch-startup.cjs');
const posix={skip:!['darwin','linux'].includes(process.platform)};

function setup(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rl-startup-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const paths=['choices','indicators'].map(name=>path.join(dir,name));
  for(const [index,p] of paths.entries()){
    const vault=openJournalVault(p);
    try{vault.save({index,live:true});}finally{vault.close();}
  }
  function start(finish=()=>{}){
    return withSwitchStartup(enroll=>{
      for(const [index,p] of paths.entries())checkout(enroll({}),p,old=>{
        assert.deepEqual(old,{index,live:true});
        return {index,live:false};
      });
      return finish();
    });
  }
  function verify(live){
    for(const [index,p] of paths.entries()){
      const vault=openJournalVault(p);
      try{assert.deepEqual(vault.read(),{index,live});}finally{vault.close();}
    }
  }
  return {paths,start,verify};
}

test('startup locks both records, releasing them untouched on late validation failure',posix,t=>{
  const {paths,start,verify}=setup(t);
  assert.throws(()=>start(()=>{
    for(const p of paths)assert.throws(()=>openJournalVault(p),/vault-busy/);
    throw Error('bad setup');
  }),/bad setup/);
  verify(true);
  assert.equal(start(()=>42),42);
  verify(false);
});

test('a busy second checkout leaves the first available to the next worker',posix,t=>{
  const {paths,start,verify}=setup(t);
  const held=openJournalVault(paths[1]);
  try{assert.throws(()=>start(),/vault-busy/);}finally{held.close();}
  verify(true);
});

test('a second staging failure cancels the first pending marker',posix,t=>{
  const {start,verify}=setup(t);
  const original=fs.openSync;
  let staged=0;
  t.mock.method(fs,'openSync',function(file,...args){
    if(path.basename(file)==='reflexloop.pending'&&++staged===2)throw Error('staging failure');
    return original(file,...args);
  });
  assert.throws(()=>start(),/vault-io/);
  assert.equal(staged,2);
  verify(true);
});

test('a second marker publication failure restores both previous records under lock',posix,t=>{
  const {paths,start,verify}=setup(t);
  const original=fs.renameSync;
  let publications=0;
  t.mock.method(fs,'renameSync',function(from,to){
    for(const dir of paths)assert.ok(fs.existsSync(path.join(dir,'reflexloop.lock')));
    if(++publications===2)throw Error('rename failure');
    return original(from,to);
  });
  assert.throws(()=>start(),/vault-io/);
  assert.ok(publications>2);
  verify(true);
});

test('a directory sync failure after the second rename also restores both records',posix,t=>{
  const {start,verify}=setup(t);
  const sync=fs.fsyncSync,rename=fs.renameSync;
  let publications=0,failed=false;
  t.mock.method(fs,'renameSync',function(from,to){
    rename(from,to);publications++;
  });
  t.mock.method(fs,'fsyncSync',function(fd){
    if(publications===2&&!failed){
      failed=true;
      throw Error('sync failure');
    }
    return sync(fd);
  });
  assert.throws(()=>start(),/vault-io/);
  assert.equal(failed,true);
  verify(true);
});
