'use strict';
// Construct the worker synchronously before consuming either single-use
// record. No host calls or IPC may run inside this short, locked section.
const {openJournalVault}=require('./sdk.cjs');

// Enroll only the actual private worker configuration objects. Do not add
// callbacks to persisted options or change the public JS pilot interface.
const groups=new WeakMap();
function checkout(input,dir,validate){
  const slots=groups.get(input);
  const vault=openJournalVault(dir);
  if(!slots){
    // Standalone callers keep their immediate, single-use checkout.
    try{vault.save(validate(vault.read()));}finally{vault.close();}
    return;
  }
  const slot={vault};
  slots.push(slot);
  slot.old=vault.read();
  slot.marker=validate(slot.old);
}

function withSwitchStartup(build){
  const slots=[],configs=[];
  function enroll(input){
    if(input===undefined)return;
    if(!input||typeof input!=='object'||groups.has(input))throw Error('invalid-switch-storage');
    configs.push(input);
    groups.set(input,slots);
    return input;
  }
  try{
    const worker=build(enroll);
    // A failed validation or temporary write leaves both originals intact.
    for(const slot of slots)slot.commit=slot.vault.prepare(slot.marker);
    try{
      for(const slot of slots){
        slot.publishing=true;
        slot.commit();
      }
    }catch(error){
      // Compensate under the original locks, including a rename followed by
      // a failed fsync. A previously empty store has no evidence to restore.
      // An interrupted process may still leave a cold (never live) marker.
      const failures=[error];
      for(const slot of slots)if(slot.publishing&&slot.old){
        try{slot.vault.save(slot.old);}catch(e){failures.push(e);}
      }
      if(failures.length>1)throw new AggregateError(failures,'switch-startup-rollback');
      throw error;
    }
    return worker;
  }finally{
    for(const input of configs)groups.delete(input);
    let failure;
    for(const slot of slots){
      try{slot.vault.close();}catch(e){failure??=e;}
    }
    if(failure)throw failure;
  }
}

module.exports={withSwitchStartup,checkout};
