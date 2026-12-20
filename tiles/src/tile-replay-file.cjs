'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const {randomBytes}=require('node:crypto');

function check(ok){
  if(!ok)throw Object.assign(new Error('Replay location unavailable.'),{code:'TILE_UNSAFE'});
}
async function checkDirectory(dir){
  const st=await fs.lstat(dir);
  check(st.isDirectory()&&st.uid===process.getuid()&&!(st.mode&0o022)&&await fs.realpath(dir)===dir);
}

// Only the local host supplies home and the already rendered journal.
async function saveReplay(home,html){
  if(typeof html!=='string'||!html)throw new TypeError('Expected replay HTML.');
  check(typeof home==='string'&&path.isAbsolute(home)&&path.resolve(home)===home&&
    path.basename(home)&&!/[\x00-\x1f]/.test(home)&&typeof process.getuid==='function');
  if(process.platform==='darwin'&&/^\/(var|tmp)\//.test(home))home='/private'+home;
  await checkDirectory(home);
  const dir=path.join(home,'ReflexLoop-Replays');
  try{await fs.mkdir(dir,{mode:0o700})}catch(e){if(e.code!=='EEXIST')throw e}
  await checkDirectory(dir);

  const stamp=new Date().toISOString().replace(/:/g,'-');
  const name=`ReflexLoop-${stamp}-${randomBytes(8).toString('hex')}.html`;
  const tmp=path.join(dir,'.'+name+'.pending');
  const fd=await fs.open(tmp,'wx',0o600);
  try{
    try{
      const st=await fd.stat();
      check(st.isFile()&&st.uid===process.getuid()&&st.nlink===1&&(st.mode&0o7777)===0o600);
      await fd.writeFile(html,'utf8');
      await fd.sync();
    }finally{await fd.close()}
    // Publish only a complete replay. link refuses even a racing create.
    await fs.link(tmp,path.join(dir,name));
    return name;
  }finally{await fs.unlink(tmp)}
}

module.exports={saveReplay};
