'use strict';
const {createHash}=require('node:crypto');
const fs=require('node:fs'),path=require('node:path');
const scripts=['transition-book.cjs','screen-sequence.cjs','branch-watch.cjs','detail-watch.cjs',
  'live-history.cjs','watch-review.cjs','detail-demo.cjs','window-source.cjs','watch-viewer.js'];
function render(){
  const read=f=>fs.readFileSync(path.join(__dirname,f),'utf8').replace(/\r\n/g,'\n');
  const template=read('watch-template.html'),parts=scripts.map(read);
  if(parts.some(p=>/<\/script/i.test(p))||template.split('__SCRIPTS__').length!==2||
    template.split('__HASHES__').length!==2)throw Error('invalid-watch-template');
  const hashes=parts.map(p=>"'sha256-"+createHash('sha256').update(p).digest('base64')+"'").join(' ');
  return template.replace('__HASHES__',hashes).replace('__SCRIPTS__',()=>parts.map(p=>'<script>'+p+'</script>').join('\n'));
}
module.exports={render};
if(require.main===module){
  if(process.argv.length!==3)throw Error('Usage: node build-watch.cjs NEW_FILE.html');
  fs.writeFileSync(process.argv[2],render(),{mode:0o600,flag:'wx'});
}
