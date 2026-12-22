'use strict';
// Shared, offline rendering fixture for the JS and Python practice hosts.
// Only the isolated host reads the native state and trusted click log.
const defaults=[
  [['API',false],['DNS',false],['TLS',true],['VPN',false]],
  [['Push',true],['Mail',false],['Chat',false]],
  [['Blue',false],['Gold',true],['Gray',false],['Mint',false]]
];
const markup=`<!doctype html><html lang="en"><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<style>
*{box-sizing:border-box}body{font:17px Arial,sans-serif;margin:0;background:#f6f6f1;color:#171713}
header{height:72px;display:flex;align-items:center;justify-content:space-between;background:#171713;color:#fff;padding:0 42px}
header strong{font-size:24px}footer{position:absolute;bottom:18px;left:42px;font:15px monospace}
main{padding:24px 44px}section{display:flex;align-items:center;gap:30px;height:106px;padding:0 20px;border-bottom:2px solid #dfdfd9}
input{appearance:none;border:0;box-shadow:none;outline:0;width:52px;height:52px;flex-shrink:0;margin:0;cursor:pointer;background:#222527;border-radius:6px;background-repeat:no-repeat;background-position:center}
input:not(:checked){background-image:linear-gradient(#777,#777);background-size:26px 26px}
input:checked{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='26' height='26'%3E%3Cpath fill='%23baff41' d='M0 0H26V26H0z'/%3E%3Cpath fill='none' stroke='%23161616' stroke-width='3' d='M5 12l6 6L21 7'/%3E%3C/svg%3E")}
label{font:bold 40px/46px Arial,sans-serif;display:block;cursor:pointer;white-space:nowrap}
aside{background:linear-gradient(to right,#3e4550 55%,#bbbeb9 55%);height:30px;flex-grow:1;min-width:300px}
#notice{font:bold 24px monospace;background:#ff86ae;color:#131315;padding:6px 18px}
body[data-v="1"]{background:#e2e9f1}body[data-v="1"] main{padding:32px 110px}
body[data-v="1"] section{border:0;flex-direction:row-reverse;justify-content:flex-start;margin:0 0 20px;background:white;padding-right:75px;height:116px}
body[data-v="1"] input{border-radius:1px}body[data-v="2"]{background:#18191b;color:white}
body[data-v="2"] main{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;padding:74px 28px}
body[data-v="2"] section{flex-direction:column;gap:26px;height:295px;justify-content:center;min-width:0;background:#29292d;border:0;border-top:9px solid #ff86ae}
body[data-v="2"] input{border-radius:50%;background-color:#111}
</style>
<header><strong></strong><b id="notice" hidden>Review required</b><span>Sandbox / preview</span></header>
<main></main><footer>Local draft only · No changes published</footer></html>`;
const mount=config=>{
  const main=document.querySelector('main'),notice=document.getElementById('notice');
  const events=[];
  let version=1,index=0,visit=0;
  const inputs=()=>[...main.querySelectorAll('input')];
  function show(i){
    visit++;version++;index=i;
    document.body.dataset.v=String(i);notice.hidden=true;
    document.querySelector('strong').textContent=['Services   /   Traffic','Notifications   /   Channels','Workspace   /   Views'][i];
    main.replaceChildren();
    for(const [j,[name,on]] of config[i].entries()){
      const section=document.createElement('section'),input=document.createElement('input');
      const label=document.createElement('label');
      label.textContent=name;
      input.type='checkbox';input.id=label.htmlFor='opt-'+j;input.checked=on;
      input.addEventListener('change',e=>{
        if(e.isTrusted){config[i][j][1]=input.checked;version++;}
      });
      section.append(input,label);if(i===0)section.append(document.createElement('aside'));
      main.append(section);
    }
  }
  document.addEventListener('click',e=>{
    events.push({x:e.clientX,y:e.clientY,trusted:e.isTrusted,text:e.target.labels?.[0]?.textContent??null});
  },true);
  show(0);
  function read(){
    return {version,visit,index,events:events.slice(),blocked:!notice.hidden,
      rows:inputs().map(el=>{
        const {x,y,width,height}=el.getBoundingClientRect();
        return {x,y,width,height,text:el.labels[0].textContent,on:el.checked,
          available:!el.disabled&&document.elementFromPoint(x+width/2,y+height/2)===el};
      })};
  }
  return {read,show,notice:show=>{notice.hidden=!show;version++;}};
};
module.exports={markup,defaults,mount};
if(require.main===module)process.stdout.write(JSON.stringify({markup,defaults,mount:mount.toString()}));
