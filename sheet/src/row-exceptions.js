// One correction leaves a choice of explanations, each a single literal
// column/value pair. Different corrections apply independently.
(function(root,build){
  'use strict';
  const api=build();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.RowExceptions=api;
})(globalThis,()=>{
  'use strict';
  const freeze=Object.freeze,validated=new WeakSet();
  const readable=s=>typeof s==='string'&&s.trim()!==''&&
    !/[\p{Default_Ignorable_Code_Point}\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u.test(s);
  function need(ok,message='无法核对这条例外，请检查表格和条件。'){
    if(!ok)throw new TypeError(message);
  }
  function own(obj,key){
    const d=obj&&Object.getOwnPropertyDescriptor(obj,key);
    need(d&&Object.hasOwn(d,'value'));
    return d.value;
  }

  // A scan visits the selected row only. Headers are untrusted literal names.
  function context(table,to){
    const headers=own(table,'headers'),rows=own(table,'rows');
    need(Array.isArray(headers)&&headers.length>0&&headers.length<=32);
    need(Array.isArray(rows)&&Number.isInteger(to)&&to>=0&&to<rows.length);
    const row=own(rows,to),fields=new Map();
    need(Array.isArray(row)&&row.length===headers.length);
    for(let i=0;i<headers.length;i++){
      const key=own(headers,i),value=own(row,i);
      need(typeof key==='string'&&key.trim()!==''&&!fields.has(key)&&typeof value==='string');
      fields.set(key,value);
    }
    return fields;
  }
  function choices(table,to,group,column){
    const row=context(table,to);
    need(group!==column&&row.has(group)&&row.has(column));
    const out=[];
    for(const [field,value] of row)
      if(field!==group&&field!==column&&readable(field)&&readable(value))
        out.push(freeze({field,value}));
    return freeze(out);
  }
  function groupOf(items){
    need(Array.isArray(items)&&items.length>0&&items.length<=32,
      '没有可用的其他列，请先核对原表。');
    const names=new Set(),group=[];
    for(let i=0;i<items.length;i++){
      const item=own(items,i);
      need(item&&typeof item==='object'&&Reflect.ownKeys(item).length===2);
      const field=own(item,'field'),value=own(item,'value');
      need(readable(field)&&readable(value)&&!names.has(field));
      names.add(field);
      group.push(freeze({field,value}));
    }
    return freeze(group);
  }
  function seal(groups){
    // Reuse validated immutable snapshots during a batch. Do not cache
    // caller-owned objects, sheets or rows.
    validated.add(groups);
    return freeze(groups);
  }
  function checked(rules){
    if(validated.has(rules))return rules;
    need(Array.isArray(rules)&&rules.length<=32);
    return seal(Array.from({length:rules.length},(_,i)=>groupOf(own(rules,i))));
  }
  function remember(rules,items,field=null){
    const old=checked(rules),all=groupOf(items);
    const group=field===null?all:freeze(all.filter(x=>x.field===field));
    need(group.length>0,'请选择该行中有明确内容的其他列。');
    const selected=new Map(group.map(x=>[x.field,x.value]));
    if(old.some(g=>g.length===group.length&&g.every(x=>selected.get(x.field)===x.value)))return old;
    need(old.length<32,'已记录 32 组例外，请先核对或重新示范。');
    return seal([...old,group]);
  }

  // No match in any group permits the original action. A fully matched
  // group vetoes it under every remaining explanation. Otherwise ask.
  function classify(groups,row){
    let answer='pass';
    for(const group of groups){
      let hits=0;
      for(const {field,value} of group){
        need(row.has(field),'表头有变化，无法核对例外。');
        if(row.get(field)===value)hits++;
      }
      if(hits===group.length)answer='exclude';
      else if(hits&&answer==='pass')answer='uncertain';
    }
    return answer;
  }
  function decide(rules,table,to){
    return classify(checked(rules),context(table,to));
  }
  function allow(rules,table,to){
    const old=checked(rules),row=context(table,to);
    need(classify(old,row)==='uncertain','只能确认原因尚不明确的行。');
    // A positive example rules out matching explanations in EVERY group.
    // Full matches were rejected above, so each old correction still has a witness.
    return seal(old.map(group=>freeze(group.filter(x=>row.get(x.field)!==x.value))));
  }
  return freeze({choices,remember,decide,allow});
});
