'use strict';
// Read-only troubleshooting. No input host, permissions, page, or model.
// Values are deliberately redacted unless the caller requests them.
const {readFileSync,statSync}=require('node:fs');
const {createSheetReader}=require('./sheet-reader.cjs');
function summary(frame,show){
  const columns=Object.entries(frame.rows[0].values).map(([name,value])=>
    ({name,type:typeof value==='string'?'date':typeof value}));
  return {rowCount:frame.rows.length,columns,...(show===true?{rows:frame.rows}:{})};
}
async function main(args){
  const language=args[0]==='--english'?'en-US':undefined;
  if(language)args.shift();
  const show=args[0]==='--show';
  if(show)args.shift();
  if(args.length<3||args.length>10)throw Error('usage');
  const [file,...columns]=args;
  const meta=statSync(file);
  if(!meta.isFile()||meta.size>8388608)throw Error('size');
  const recognize=require('./macos/ocr-worker.cjs').createMacOCRWorker({language});
  try{
    const reader=createSheetReader({columns,recognize});
    try{console.log(JSON.stringify(summary(await reader.read(readFileSync(file)),show),null,2));}
    finally{reader.close();}
  }finally{await recognize.close();}
}
if(require.main===module)main(process.argv.slice(2)).catch(error=>{
  console.error(error.message==='usage'?'node inspect-sheet.cjs [--english] [--show] image.png Label Field [MoreFields...]':
    (error.code||'unreadable-sheet'));
  process.exitCode=1;
});
module.exports={summary};
