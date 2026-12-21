'use strict';
// This proof follows one exact in-memory response through the driver's final
// receipt check. No public receipt keys, persisted bytes or automatic credit.
const tickets=new WeakMap();
function mark(response,ticket){tickets.set(response,ticket);}
function take(response){
  const t=tickets.get(response);
  tickets.delete(response);
  return t;
}
module.exports={mark,take};
