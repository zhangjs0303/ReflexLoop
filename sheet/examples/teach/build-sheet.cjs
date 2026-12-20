'use strict';
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const scripts=['tab-text','episode-pattern','guard-memory','guarded-episode','row-exceptions','sheet-practice'].map(k=>'../../src/'+k+'.js').concat(['sheet-ui.js']);
function render({bridge=false}={}){
  let html=fs.readFileSync(path.join(__dirname,'sheet.html'),'utf8');
  for(const src of scripts){
    const tag='<script src="'+src+'"></script>';
    const code=fs.readFileSync(path.join(__dirname,src),'utf8');
    if(html.split(tag).length!==2||/<\/script/i.test(code))throw Error('Unexpected script '+src);
    new vm.Script(code);
    html=html.replace(tag,()=>'<script>\n'+code+'\n</script>');
  }
  if(bridge){
    const mark='const connected=false; // host-mode';
    if(html.split(mark).length!==2)throw Error('Missing private bridge marker');
    html=html.replace(mark,'const connected=true; // host-mode');
  }
  return html.replace("script-src 'self' 'unsafe-inline'","script-src 'unsafe-inline'");
}
if(require.main===module){
  if(process.argv.length!==3)throw Error('Supply a fresh output HTML path');
  fs.writeFileSync(process.argv[2],render(),{flag:'wx'});
}
module.exports={render};
