'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {openJournalVault}=require('../vault.cjs');
const local={skip:!['linux','darwin'].includes(process.platform)};

function fixture(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'reflexloop-journal-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const journal=openJournalVault(dir);
  t.after(()=>journal.close());
  assert.equal(journal.read(),null);
  journal.save({blocked:true});
  const active=path.join(dir,'reflexloop.sealed');
  const temp=path.join(dir,'reflexloop.pending');
  const read=()=>{
    const vault=openJournalVault(dir);
    try{return vault.read();}finally{vault.close();}
  };
  return {dir,journal,active,temp,read};
}

test('staged journal stays private and cancellation keeps the review marker',local,t=>{
  const {dir,journal,active,temp,read}=fixture(t);
  const original=fs.readFileSync(active);
  const publish=journal.prepare({blocked:false,workflow:'test data'});
  assert.deepEqual(fs.readFileSync(active),original);
  assert.ok(fs.existsSync(temp));
  assert.throws(()=>openJournalVault(dir),{code:'vault-busy'});
  assert.throws(()=>journal.save({value:2}),{code:'vault-pending'});
  journal.close();
  assert.throws(publish,{code:'vault-closed'});
  assert.ok(!fs.existsSync(temp));
  assert.deepEqual(read(),{blocked:true});
});

test('only the current journal publication can replace the active record',local,t=>{
  const {journal,temp,read}=fixture(t);
  const publish=journal.prepare({value:1});
  publish();
  assert.ok(!fs.existsSync(temp));
  const next=journal.prepare({value:2});
  assert.throws(publish,{code:'vault-consumed'});
  next();
  journal.close();
  assert.deepEqual(read(),{value:2});
});

test('publication checks the staged file identity again after the approval wait',local,t=>{
  const {journal,temp,read}=fixture(t);
  const publish=journal.prepare({value:1});
  fs.renameSync(temp,temp+'.moved');
  fs.writeFileSync(temp,'replacement',{mode:0o600});
  assert.throws(publish,{code:'vault-conflict'});
  journal.close();
  assert.equal(fs.readFileSync(temp,'utf8'),'replacement');
  fs.unlinkSync(temp);
  assert.deepEqual(read(),{blocked:true});
});

test('failed pending file sync cannot consume the previous state or strand a file',local,t=>{
  const {journal,temp,read}=fixture(t);
  const sync=fs.fsyncSync;
  try{
    fs.fsyncSync=()=>{throw new Error('simulated disk error');};
    assert.throws(()=>journal.prepare({value:2}),{code:'vault-io'});
  }finally{fs.fsyncSync=sync;}
  assert.ok(!fs.existsSync(temp));
  journal.close();
  assert.deepEqual(read(),{blocked:true});
});
