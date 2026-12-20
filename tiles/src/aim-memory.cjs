'use strict';

// Learn only a normalized destination mean and the fraction of the
// forecast to travel. No screen reader, choice of targets or click API.
const {MotorGain}=require('./motor-gain.js');
const same=(a,b)=>a[0]===b[0]&&a[1]===b[1];
const distance2=(a,b)=>(a[0]-b[0])**2+(a[1]-b[1])**2;
const need=ok=>{if(!ok)throw TypeError('Invalid movement or stale receipt')};
function point(x){
  need(Array.isArray(x)&&x.length===2);
  return Object.freeze([0,1].map(i=>{
    const v=Object.getOwnPropertyDescriptor(x,i)?.value;
    need(Number.isSafeInteger(v)&&v>=0&&v<=65535);
    return v;
  }));
}
function inBounds(value,lo,hi){
  const xy=point(value);
  need(xy.every((x,i)=>x>=lo[i]&&x<=hi[i]));
  return xy;
}

function createAimMemory(){
  let count=0,mean=[0,0],gain=new MotorGain();
  let previous=null,draft=null;
  function state(){return {count,mean:mean.slice(),gain:gain.gain()}}
  function end(){previous=null;draft=null}
  function clear(){end();count=0;mean=[0,0];gain.clear()}
  // 'target' is the first click independently selected from this new
  // screenshot. 'from' is where the second click will leave the pointer.
  function stage({min,max,target,from,learn,more}){
    need(!draft&&typeof learn==='boolean'&&typeof more==='boolean');
    const lo=point(min),hi=point(max);
    need(lo.every((x,i)=>x<hi[i]));
    const y=inBounds(target,lo,hi),p=inBounds(from,lo,hi);
    if(previous)need(previous.learn===learn&&same(previous.lo,lo)&&same(previous.hi,hi));
    const nextGain=gain.fork();
    const n=count+Number(learn);
    let updated=mean;
    if(learn){
      if(previous){
        const update=nextGain.plan(previous.motion.from,previous.motion.guess);
        nextGain.feedback(update,y);
      }
      updated=mean.map((m,i)=>m+(((y[i]-lo[i])/(hi[i]-lo[i]))-m)/n);
    }
    let forecast=null;
    if(more&&n){
      const guess=updated.map((m,i)=>lo[i]+m*(hi[i]-lo[i]));
      forecast=nextGain.plan(p,guess);
      nextGain.cancel(forecast);
    }
    const ticket=Object.freeze({point:forecast&&!same(forecast.point,p)?forecast.point:null});
    draft={ticket,forecast,lo,hi,learn,n,y,updated,nextGain};
    return ticket;
  }
  // A separate host verifies the exchange and the final screen first.
  // Only a real movement receipt counts as repositioning.
  function commit(ticket,prepared=null,confirmed=true){
    need(draft&&draft.ticket===ticket);
    need(typeof confirmed==='boolean');
    const {forecast,lo,hi,learn,n,y,updated,nextGain}=draft;
    if(prepared!==null)need(ticket.point&&same(point(prepared),ticket.point));
    const motion=forecast?Object.freeze({
      from:forecast.from,guess:forecast.guess,point:prepared===null?forecast.from:forecast.point,
      count:n,gain:forecast.gain,actual:null
    }):null;
    if(!confirmed){end();return {motion:prepared===null?null:motion,resolved:null}}
    let resolved=null;
    if(previous){
      const a=previous.motion;
      const delta=distance2(a.from,y)-distance2(a.point,y);
      const result=same(a.from,a.point)?'still':delta>0?'closer':delta<0?'farther':'equal';
      resolved={motion:Object.freeze({...a,actual:y}),result};
    }
    mean=updated;count=n;gain=nextGain;
    previous=motion?{lo,hi,learn,motion}:null;draft=null;
    return {motion,resolved};
  }
  return Object.freeze({state,stage,commit,end,clear});
}
module.exports={createAimMemory};
