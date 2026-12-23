'use strict';
// Rebuild this offline viewer from the same paint probe the page adapter uses.
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const root=path.resolve(__dirname,'../..');
const source=path.join(root,fs.existsSync(path.join(root,'vision'))?'vision':'kit','pixel-paint.cjs');
function render(){
  const read=file=>fs.readFileSync(file,'utf8').replace(/\r\n?/g,'\n');
  let html=read(path.join(__dirname,'templates','motion-reader.template.html')).replace('__PROBE__',()=>read(source));
  for(const tag of ['script','style']){
    const body=html.split('<'+tag+'>')[1].split('</'+tag+'>')[0];
    const hash=createHash('sha256').update(body).digest('base64');
    html=html.replace('__'+tag.toUpperCase()+'__',hash);
  }
  return html;
}
if(require.main===module)fs.writeFileSync(path.join(__dirname,'Motion-Reader.html'),render());
module.exports={render};
