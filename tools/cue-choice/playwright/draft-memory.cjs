'use strict';
// An opaque, opt-in, process-local owner. A saved choice is never a grant
// to act. Each request supplies a fresh host, page snapshot and approver.
const {createHash}=require('node:crypto');
const {createRowHabit}=require('../row-habit.cjs');
const banks=new WeakMap();
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const need=(v,code)=>{if(!v)throw Object.assign(Error(code),{code});};
const capacity=8;

// Do not close over any old page, task, agent, authority or document handle.
// A pending chooser keeps its original host and cannot borrow another one.
function entry(){
  let host;
  const habit=createRowHabit({
    pilot:{runPlanned:plan=>host.pilot.runPlanned(plan)},
    revision:()=>host.revision(),
    decide:(...args)=>host.decide(...args),
    approve:(...args)=>host.approve(...args)
  });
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
function createDraftMemory(){
  const bank={busy:false,blocked:false,items:new Map()};
  const owner=Object.freeze({
    clear(){
      need(!bank.busy,'draft-memory-busy');
      clear(bank);bank.blocked=false;
    },
    counts:()=>Object.freeze({tasks:bank.items.size,capacity,busy:bank.busy,blocked:bank.blocked})
  });
  banks.set(owner,bank);
  return owner;
}
function acquire(memory){
  const bank=banks.get(memory);
  need(bank,'draft-memory-invalid');
  need(!bank.busy,'draft-memory-busy');
  need(!bank.blocked,'draft-memory-review');
  bank.busy=true;
  let closed=false;
  return {
    async run(host,request,{surface,mapping}){
      need(!closed&&!bank.blocked,'draft-memory-review');
      const page=hash(surface),shape=hash(mapping);
      for(const item of bank.items.values()){
        if(item.page===page)need(item.shape===shape,'draft-mapping-changed');
      }
      const {instruction,on}=request.task;
      const key=hash([page,shape,instruction,on]);
      const existing=bank.items.get(key);
      const item=existing??{page,shape,habit:entry()};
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
module.exports={createDraftMemory,acquire};
