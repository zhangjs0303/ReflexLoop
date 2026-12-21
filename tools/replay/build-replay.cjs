'use strict';
const fs=require('node:fs'),path=require('node:path');
const {createHash}=require('node:crypto');
function render({detail=false}={}){
  const read=name=>fs.readFileSync(path.join(__dirname,name),'utf8').replace(/\r\n/g,'\n');
  const code=['transition-book.cjs','screen-sequence.cjs','branch-watch.cjs','detail-watch.cjs','replay-demo.cjs','detail-demo.cjs','replay-viewer.js'].map(read);
  const hashes=code.map(s=>"'sha256-"+createHash('sha256').update(s).digest('base64')+"'").join(' ');
  const shell=read('replay-viewer.html');
  const html=detail?shell.replace('<body data-mode="loading">','<body data-mode="loading" data-initial="detail">'):shell;
  if(code.some(s=>/<\/script/i.test(s))||html.split('__BUNDLE__').length!==2||html.split('__SCRIPTS__').length!==2)
    throw Error('Unexpected script or missing template marker');
  return html.replace('__SCRIPTS__',hashes).replace('__BUNDLE__',()=>code.map(s=>'<script>'+s+'</script>').join('\n'));
}
if(require.main===module){
  const detail=process.argv.length===4&&process.argv[3]==='--detail';
  if(process.argv.length!==3&&!detail)throw Error('Usage: node build-replay.cjs NEW_FILE.html [--detail]');
  fs.writeFileSync(process.argv[2],render({detail}),{flag:'wx',mode:0o600});
}
module.exports={render};
