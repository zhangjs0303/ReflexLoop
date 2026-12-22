'use strict';
// An opaque, opt-in, process-local owner. A saved choice is never a grant
// to act. Each request supplies a fresh host, page snapshot and approver.
const {createHash}=require('node:crypto');
const {createRecordedRowHabit}=require('../row-habit.cjs');
const banks=new WeakMap();
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const need=(v,code)=>{if(!v)throw Object.assign(Error(code),{code});};
const capacity=8;

// Do not close over any old page, task, agent, authority or document handle.
// A pending chooser keeps its original host and cannot borrow another one.
function entry(journal){
  let host;
  const habit=createRecordedRowHabit({
    pilot:{runPlanned:plan=>host.pilot.runPlanned(plan)},
    revision:()=>host.revision(),
    decide:(...args)=>host.decide(...args),
    approve:(...args)=>host.approve(...args)
  },journal);
  return {close:habit.close,async run(current,request){
    need(!host,'draft-memory-busy');
    host=current;
    try{return await habit.run(request);}
    finally{host=undefined;}
  }};
}
function clear(bank){
  for(const item of bank.items.values())item.habit.close();
  bank.items.clear();
}
function createDraftMemory(){return memoryOwner();}
function openDraftMemory(options){
  const store=require('./draft-store.cjs').checkout(options,capacity);
  try{return memoryOwner(store);}
  catch(e){store.discard();throw e;}
}
// Private port only. A single checkout covers the entire draft including its
// navigation and final receipts. Closing the pipe never commits a partial run.
function openRoutineMemory(options){
  const store=require('./draft-store.cjs').checkout(options,capacity,true);
  try{
    const memory=memoryOwner(store);
    return {memory,workflow:store.workflow,expires:store.expires,discard:store.discard};
  }catch(e){store.discard();throw e;}
}
function memoryOwner(store){
  const bank={busy:false,closed:false,blocked:store?.blocked??false,items:new Map(),store};
  for(const {key,page,shape,journal} of store?.items??[]){
    bank.items.set(key,{page,shape,journal,habit:entry(journal)});
  }
  if(store)store.items.length=0;
  function idle(){
    need(!bank.closed,'draft-memory-closed');
    need(!bank.busy,'draft-memory-busy');
  }
  function finish(save,state,stage=false){
    idle();bank.closed=true;
    const records=[];
    try{
      // The checkout already wrote the review marker. Dropping a routine
      // must never overwrite it with a clean but empty row history.
      if(store.routine&&!save){
        store.discard();
        return Object.freeze({saved:0,blocked:true});
      }
      if(save&&!bank.blocked){
        for(const [key,{page,shape,journal}] of bank.items){
          if(journal.identity&&journal.events.length)records.push({key,page,shape,journal});
        }
      }
      if(store.routine&&save&&!bank.blocked&&records.length!==bank.items.size){
        store.discard();
        need(false,'draft-incomplete-history');
      }
      const receipt=Object.freeze({saved:records.length,blocked:bank.blocked});
      if(stage){
        need(!bank.blocked,'draft-memory-review');
        const publish=store.prepare(records,state);
        return ()=>{publish();return receipt;};
      }
      store.finish(bank.blocked,records,state);
      return receipt;
    }finally{clear(bank);}
  }
  const owner=Object.freeze({
    clear(){
      idle();clear(bank);bank.blocked=false;
    },
    ...(store?.routine?{prepare:state=>finish(true,state,true)}:{}),
    ...(store?{saveAndClose:state=>finish(true,state),discardAndClose:()=>finish(false),
      reviewAndClose(){idle();bank.blocked=true;return finish(false);}}:{}),
    counts:()=>Object.freeze({...(store?{closed:bank.closed}:{}),tasks:bank.items.size,capacity,busy:bank.busy,blocked:bank.blocked})
  });
  banks.set(owner,bank);
  return owner;
}
function acquire(memory){
  const bank=banks.get(memory);
  need(bank,'draft-memory-invalid');
  need(!bank.closed,'draft-memory-closed');
  bank.store?.current();
  need(!bank.busy,'draft-memory-busy');
  need(!bank.blocked,'draft-memory-review');
  bank.busy=true;
  let closed=false;
  return {
    guard(){bank.store?.current();},
    async run(host,request,{surface,mapping,transfer=false}){
      need(!closed&&!bank.blocked,'draft-memory-review');
      const page=hash(surface),shape=hash(mapping);
      for(const item of bank.items.values()){
        if(item.page===page)need(item.shape===shape,'draft-mapping-changed');
      }
      const {instruction,on}=request.task;
      const key=hash([page,shape,instruction,on]);
      let existing=bank.items.get(key);
      // A transferred visit may replay only the source's existing evidence.
      if(transfer)need((!bank.store||bank.store.routine)&&existing&&
        (!existing.journal||existing.journal.events.length<bank.store.maxEvents),'draft-transfer-unavailable');
      if(existing?.journal&&existing.journal.events.length>=bank.store.maxEvents){
        existing.habit.close();existing=undefined;
      }
      const journal=bank.store?{events:[]}:undefined;
      const item=existing??{page,shape,journal,habit:entry(journal)};
      bank.items.delete(key);
      if(bank.items.size>=capacity){
        const oldest=bank.items.keys().next().value;
        bank.items.get(oldest).habit.close();
        bank.items.delete(oldest);
      }
      bank.items.set(key,item);
      const result=await item.habit.run(host,request);
      return {...result,memory:existing?'resumed':'new'};
    },
    review(){
      need(!closed,'draft-memory-invalid');
      bank.blocked=true;clear(bank);
    },
    release(){
      if(!closed){closed=true;bank.busy=false;}
    }
  };
}
module.exports={createDraftMemory,openDraftMemory,openRoutineMemory,acquire};
